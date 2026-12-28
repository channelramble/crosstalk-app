package main

import (
	"flag"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "write licenses.txt again")

// The systems it's built for (hub/door/build.sh).
var targets = []string{"darwin/arm64", "darwin/amd64", "linux/amd64", "linux/arm64"}

// linked says which modules end up in the program, with where their source is here.
func linked(t *testing.T) map[string]string {
	t.Helper()
	mods := map[string]string{}
	for _, target := range targets {
		goos, goarch, _ := strings.Cut(target, "/")
		cmd := exec.Command("go", "list", "-deps", "-f", "{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}}\t{{.Dir}}{{end}}{{end}}", ".")
		cmd.Env = append(os.Environ(), "GOOS="+goos, "GOARCH="+goarch, "CGO_ENABLED=0")
		out, err := cmd.Output()
		if err != nil {
			t.Fatalf("%s: %v", target, err)
		}
		for _, line := range strings.Split(string(out), "\n") {
			if mod, dir, ok := strings.Cut(line, "\t"); ok {
				mods[mod] = dir
			}
		}
	}
	return mods
}

var isLicense = regexp.MustCompile(`(?i)^(licen[sc]e|copying|notice|patents)([.-].*)?$`)

// The program is built from the work of others, whose licenses go with it: `crosstalk-door --licenses` says them all.
// After a change of go.mod: go test -run TestLicenses -update.
func TestLicenses(t *testing.T) {
	mods := linked(t)
	mods["Go "+runtime.Version()] = runtime.GOROOT()
	names := make([]string, 0, len(mods))
	for m := range mods {
		names = append(names, m)
	}
	sort.Strings(names)
	if *update {
		var b strings.Builder
		b.WriteString("crosstalk-door is built with the work of others. These are their licenses.\n")
		for _, m := range names {
			entries, err := os.ReadDir(mods[m])
			if err != nil {
				t.Fatal(err)
			}
			found := 0
			fmt.Fprintf(&b, "\n%s\n%s\n", strings.Repeat("=", 100), m)
			for _, e := range entries {
				if e.IsDir() || !isLicense.MatchString(e.Name()) || strings.HasSuffix(e.Name(), ".go") {
					continue
				}
				text, err := os.ReadFile(filepath.Join(mods[m], e.Name()))
				if err != nil {
					t.Fatal(err)
				}
				fmt.Fprintf(&b, "\n--- %s\n\n%s\n", e.Name(), strings.TrimSpace(strings.ReplaceAll(string(text), "\r\n", "\n")))
				found++
			}
			if found == 0 {
				t.Errorf("%s has no license file in %s", m, mods[m])
			}
		}
		if err := os.WriteFile("licenses.txt", []byte(b.String()), 0o644); err != nil {
			t.Fatal(err)
		}
		licenses = b.String()
	}
	for _, m := range names {
		// The Go that builds it can be a newer one than the text was made with: its license is the same.
		if name := m; strings.HasPrefix(name, "Go go") {
			m = "Go go"
		}
		if !strings.Contains(licenses, "\n"+m) {
			t.Errorf("licenses.txt says nothing of %s", m)
		}
	}
}
