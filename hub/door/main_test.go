package main

import (
	"crypto/tls"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"

	"tailscale.com/ipn"
)

// front is the door as the internet sees it, without Tailscale: its server on a listener of this machine, before a hub
// that answers with `hub`.
func front(t *testing.T, hub http.HandlerFunc) string {
	t.Helper()
	back := httptest.NewServer(hub)
	t.Cleanup(back.Close)
	to, _ := url.Parse(back.URL)
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	d := &door{target: to, open: paths{"/mcp"}}
	go d.serve(ln)
	return "http://" + ln.Addr().String()
}

// relayed hands out connections the way Tailscale does for a public address: encrypted, with the caller's own address.
type relayed struct {
	net.Listener
	tls *tls.Config
	src netip.AddrPort
}

func (l relayed) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	return tls.Server(&ipn.FunnelConn{Conn: c, Src: l.src}, l.tls), nil
}

func TestTheHubHearsWhoCalls(t *testing.T) {
	back := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, strings.Join(r.Header.Values("Crosstalk-Door-From"), ","))
	}))
	defer back.Close()
	// Only for its certificate, and a client that trusts it.
	safe := httptest.NewTLSServer(nil)
	defer safe.Close()
	to, _ := url.Parse(back.URL)
	for src, want := range map[string]string{"160.79.104.7:5000": "160.79.104.7", "[::ffff:160.79.104.8]:5000": "160.79.104.8", "[2001:db8::7]:5000": "2001:db8::7"} {
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		d := &door{target: to, open: paths{"/mcp"}}
		go d.serve(relayed{ln, &tls.Config{Certificates: safe.TLS.Certificates}, netip.MustParseAddrPort(src)})
		req, _ := http.NewRequest("POST", "https://"+ln.Addr().String()+"/mcp", strings.NewReader("x"))
		req.Header.Set("Crosstalk-Door-From", "153.61.216.1")
		res, err := safe.Client().Do(req)
		if err != nil {
			t.Fatal(err)
		}
		got, _ := io.ReadAll(res.Body)
		res.Body.Close()
		ln.Close()
		if string(got) != want {
			t.Errorf("from %s the hub was told %q, not %q", src, got, want)
		}
	}
}

func TestOnlyExactPaths(t *testing.T) {
	var seen []string
	at := front(t, func(w http.ResponseWriter, r *http.Request) { seen = append(seen, r.URL.Path) })
	for path, want := range map[string]int{"/mcp": 200, "/": 404, "/mcp/": 404, "/mcp/x": 404, "/api/state": 404, "/%6dcp": 404, "/x/../mcp": 404, "//mcp": 404} {
		req, _ := http.NewRequest("GET", at, nil)
		req.URL.Opaque = path
		res, err := http.DefaultTransport.RoundTrip(req)
		if err != nil {
			t.Fatal(path, err)
		}
		res.Body.Close()
		if res.StatusCode != want {
			t.Errorf("%s: %d, not %d", path, res.StatusCode, want)
		}
	}
	if len(seen) != 1 {
		t.Errorf("the hub heard %v", seen)
	}
}

func TestNobodySaysWhereTheyAreFrom(t *testing.T) {
	at := front(t, func(w http.ResponseWriter, r *http.Request) { io.WriteString(w, r.Header.Get("Crosstalk-Door-From")) })
	req, _ := http.NewRequest("POST", at+"/mcp", strings.NewReader("x"))
	req.Header.Set("Crosstalk-Door-From", "160.79.104.1")
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	if got, _ := io.ReadAll(res.Body); len(got) != 0 {
		t.Errorf("the hub was told %q", got)
	}
}

// A call that's held longer than a request may take to arrive still gets its answer, piece by piece as it comes.
func TestAHeldCallLasts(t *testing.T) {
	defer func(was time.Duration) { arrives = was }(arrives)
	arrives = 300 * time.Millisecond
	left := make(chan struct{}, 1)
	at := front(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "text/event-stream")
		io.WriteString(w, ": working\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-time.After(1200 * time.Millisecond):
			io.WriteString(w, "data: "+string(body)+"\n\n")
		case <-r.Context().Done():
			left <- struct{}{}
		}
	})
	began := time.Now()
	res, err := http.Post(at+"/mcp", "application/json", strings.NewReader("hello"))
	if err != nil {
		t.Fatal(err)
	}
	if took := time.Since(began); took > time.Second {
		t.Errorf("the first sign of life took %s", took)
	}
	got, err := io.ReadAll(res.Body)
	if err != nil || !strings.Contains(string(got), "data: hello") {
		t.Errorf("got %q (%v)", got, err)
	}
	if len(left) != 0 {
		t.Error("the hub saw the caller leave")
	}
}

// The hub hears it when the caller hangs up: what it had for them isn't given away.
func TestHangingUpIsHeard(t *testing.T) {
	left := make(chan struct{}, 1)
	at := front(t, func(w http.ResponseWriter, r *http.Request) {
		io.ReadAll(r.Body)
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		left <- struct{}{}
	})
	res, err := http.Post(at+"/mcp", "application/json", strings.NewReader("hello"))
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	select {
	case <-left:
	case <-time.After(3 * time.Second):
		t.Error("the hub wasn't told")
	}
}

func TestSlowSendersAreLetGo(t *testing.T) {
	defer func(was time.Duration) { arrives = was }(arrives)
	arrives = 200 * time.Millisecond
	at := front(t, func(w http.ResponseWriter, r *http.Request) {
		if _, err := io.ReadAll(r.Body); err == nil {
			t.Error("the hub took half a request for a whole one")
		}
	})
	c, err := net.Dial("tcp", strings.TrimPrefix(at, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	io.WriteString(c, "POST /mcp HTTP/1.1\r\nHost: x\r\nContent-Length: 100\r\n\r\nhalf")
	c.SetReadDeadline(time.Now().Add(5 * time.Second))
	if got, err := io.ReadAll(c); err != nil {
		t.Errorf("the line is still open after 5 seconds (%q)", got)
	}
}
