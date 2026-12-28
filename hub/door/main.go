// The door: the one part of Crosstalk the internet can reach, and only once its owner has opened it.
//
// It is a device of its own in the owner's Tailscale network, with a public address (Tailscale Funnel, port 443). Behind
// it is nothing but the few exact paths it's given, passed on to a small listener of the hub on this machine. Encryption
// ends here: Tailscale's relays only see sealed bytes. It never outlives the hub: when its input closes, so does it.
//
// It says how it stands as one JSON object per line: starting, sign-in {url}, approval {url}, allow {url}, open {url},
// trouble {why}.
package main

import (
	"bufio"
	"context"
	"crypto/tls"
	_ "embed"
	"encoding/json"
	"errors"
	"flag"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"golang.org/x/net/netutil"
	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/ipn"
	"tailscale.com/tsnet"
)

// Version is set by the build.
var Version = "dev"

// What it's built with, and under which licenses (licenses_test.go keeps it whole).
//
//go:embed licenses.txt
var licenses string

type says struct {
	State string `json:"state"`
	URL   string `json:"url,omitempty"`
	Why   string `json:"why,omitempty"`
	Name  string `json:"name,omitempty"`
}

type paths []string

func (p *paths) String() string { return strings.Join(*p, " ") }
func (p *paths) Set(s string) error {
	if !strings.HasPrefix(s, "/") || s == "/" || strings.ContainsAny(s, "?#%\\") || strings.Contains(s, "..") {
		return errors.New("a path like /this, never everything")
	}
	*p = append(*p, s)
	return nil
}

func main() {
	var open paths
	dir := flag.String("dir", "", "where this device keeps its identity")
	name := flag.String("name", "", "its name in the Tailscale network")
	to := flag.String("to", "", "the hub's listener on this machine")
	control := flag.String("control", "", "another coordination server (for tests)")
	version := flag.Bool("version", false, "say the version")
	whose := flag.Bool("licenses", false, "say the licenses of what it's built with")
	flag.Var(&open, "path", "a path that's passed on (can be given several times)")
	flag.Parse()
	if *version {
		os.Stdout.WriteString(Version + "\n")
		return
	}
	if *whose {
		os.Stdout.WriteString(licenses)
		return
	}
	target, err := url.Parse(*to)
	if err != nil || *dir == "" || *name == "" || len(open) == 0 || !local127(target) {
		log.Fatal("usage: crosstalk-door --dir DIR --name NAME --to http://127.0.0.1:PORT --path /one [--path /two]")
	}
	// Nothing about this device or who knocks goes to Tailscale's log service, and the router isn't asked to open a port:
	// what knocks comes through Tailscale's relays, and macOS would ask the owner about reaching the home network.
	envknob.Setenv("TS_NO_LOGS_NO_SUPPORT", "true")
	envknob.Setenv("TS_DISABLE_PORTMAPPER", "true")

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	d := &door{srv: &tsnet.Server{Dir: *dir, Hostname: *name, ControlURL: *control, UserLogf: func(string, ...any) {}}, name: *name, target: target, open: open}
	go d.listen(stop)
	if err := d.run(ctx); err != nil && ctx.Err() == nil {
		d.say(says{State: "trouble", Why: err.Error()})
		d.srv.Close()
		os.Exit(1)
	}
	d.srv.Close()
}

func local127(u *url.URL) bool {
	ip, err := netip.ParseAddr(u.Hostname())
	return u.Scheme == "http" && err == nil && ip.IsLoopback() && u.Port() != "" && (u.Path == "" || u.Path == "/")
}

type door struct {
	srv    *tsnet.Server
	name   string
	target *url.URL
	open   paths
	mu     sync.Mutex
	last   says
}

// say writes the state, once per change.
func (d *door) say(s says) {
	s.Name = d.name
	d.mu.Lock()
	defer d.mu.Unlock()
	if s == d.last {
		return
	}
	d.last = s
	json.NewEncoder(os.Stdout).Encode(s)
}

// listen closes the door when the hub is gone (its end of the input closes), or signs this device out when it says so.
func (d *door) listen(stop func()) {
	in := bufio.NewScanner(os.Stdin)
	for in.Scan() {
		if in.Text() != "sign out" {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		if lc, err := d.srv.LocalClient(); err == nil {
			lc.Logout(ctx)
		}
		cancel()
		d.say(says{State: "signed out"})
	}
	stop()
}

func (d *door) run(ctx context.Context) error {
	d.say(says{State: "starting"})
	if err := d.srv.Start(); err != nil {
		return err
	}
	lc, err := d.srv.LocalClient()
	if err != nil {
		return err
	}
	var serving net.Listener
	defer func() {
		if serving != nil {
			serving.Close()
		}
	}()
	for {
		wait := 1500 * time.Millisecond
		st, err := lc.StatusWithoutPeers(ctx)
		if err != nil {
			return err
		}
		switch st.BackendState {
		case ipn.NeedsLogin.String():
			// A key that ran out, or a device taken out of the network: its owner signs it in again.
			if st.AuthURL != "" {
				d.say(says{State: "sign-in", URL: st.AuthURL})
			}
		case ipn.NeedsMachineAuth.String():
			d.say(says{State: "approval", URL: "https://login.tailscale.com/admin/machines"})
		case ipn.Running.String():
			if serving != nil {
				wait = 10 * time.Second
				break
			}
			if len(st.CertDomains) == 0 || ipn.CheckFunnelAccess(443, st.Self) != nil {
				d.say(says{State: "allow", URL: d.allow(ctx, lc)})
				wait = 3 * time.Second
				break
			}
			// The certificate first: whoever knocks finds a door that opens at once.
			c, cancel := context.WithTimeout(ctx, 90*time.Second)
			_, _, err := lc.CertPair(c, st.CertDomains[0])
			cancel()
			if err != nil {
				d.say(says{State: "trouble", Why: "No certificate yet: " + err.Error()})
				wait = 20 * time.Second
				break
			}
			ln, err := d.srv.ListenFunnel("tcp", ":443", tsnet.FunnelOnly())
			if err != nil {
				d.say(says{State: "trouble", Why: err.Error()})
				wait = 10 * time.Second
				break
			}
			serving = ln
			go d.serve(ln)
			d.say(says{State: "open", URL: "https://" + st.CertDomains[0]})
		}
		select {
		case <-ctx.Done():
			return nil
		case <-time.After(wait):
		}
	}
}

// allow is where the owner lets this device have a public address, if their network doesn't yet.
func (d *door) allow(ctx context.Context, lc *local.Client) string {
	c, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if res, err := lc.QueryFeature(c, "funnel"); err == nil && strings.HasPrefix(res.URL, "https://login.tailscale.com/") {
		return res.URL
	}
	return "https://login.tailscale.com/admin/dns"
}

type fromKey struct{}

// Where a call from the internet comes from, as Tailscale's relay says. It's the connection's own address from here on:
// that's all that can still be asked once the limit on open connections has wrapped it.
type caller struct{ netip.AddrPort }

func (caller) Network() string { return "tcp" }

type called struct {
	net.Conn
	from caller
}

func (c called) RemoteAddr() net.Addr { return c.from }

type callers struct{ net.Listener }

func (l callers) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if t, ok := c.(*tls.Conn); ok && err == nil {
		if f, ok := t.NetConn().(*ipn.FunnelConn); ok {
			return called{c, caller{f.Src}}, nil
		}
	}
	return c, err
}

// How long a request may take to arrive. Its answer may take longer (Go lifts this once the request is there): Duet's
// calls are held for minutes.
var arrives = 90 * time.Second

// What one may weigh: a file that's written can be long.
const heaviest = 24 << 20

func (d *door) serve(ln net.Listener) {
	pass := &httputil.ReverseProxy{
		Rewrite: func(r *httputil.ProxyRequest) {
			r.SetURL(d.target)
			r.Out.Host = r.In.Host
			r.Out.Header.Del("Crosstalk-Door-From")
			if from, ok := r.In.Context().Value(fromKey{}).(string); ok {
				r.Out.Header.Set("Crosstalk-Door-From", from)
			}
		},
		FlushInterval: -1,
		ErrorLog:      log.New(io.Discard, "", 0),
		ErrorHandler:  func(w http.ResponseWriter, _ *http.Request, _ error) { w.WriteHeader(http.StatusBadGateway) },
	}
	srv := &http.Server{
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			for _, p := range d.open {
				if r.URL.Path == p && r.URL.RawPath == "" {
					r.Body = http.MaxBytesReader(w, r.Body, heaviest)
					pass.ServeHTTP(w, r)
					return
				}
			}
			// As if nothing were here.
			w.WriteHeader(http.StatusNotFound)
		}),
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			if a, ok := c.RemoteAddr().(caller); ok {
				return context.WithValue(ctx, fromKey{}, a.Addr().Unmap().String())
			}
			return ctx
		},
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       arrives,
		IdleTimeout:       2 * time.Minute,
		MaxHeaderBytes:    16 << 10,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
	srv.Serve(netutil.LimitListener(callers{ln}, 64))
}
