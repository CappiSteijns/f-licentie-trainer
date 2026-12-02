//go:build windows

package main

import (
	_ "embed"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"

	"fyne.io/systray"
)

//go:embed icon.ico
var iconICO []byte

// platformMain: op Windows draait het programma zonder zwart venster. Er komt een icoontje bij de klok
// (Openen / Afsluiten) en de website opent in een eigen venster, als een gewone app.
func platformMain(port int, runApp func() error) {
	url := fmt.Sprintf("http://localhost:%d", port)
	ready := make(chan struct{})
	go func() {
		<-ready // pas stoppen als het icoontje er is
		if err := runApp(); err != nil {
			messageBox("F-licentie", err.Error())
		}
		systray.Quit()
	}()
	systray.Run(func() {
		systray.SetIcon(iconICO)
		systray.SetTitle("F-licentie")
		systray.SetTooltip("F-licentie oefenen")
		open := systray.AddMenuItem("Openen", "Open F-licentie")
		lanItem := systray.AddMenuItem("", "")
		lanItem.Disable()
		lanItem.Hide()
		systray.AddSeparator()
		quit := systray.AddMenuItem("Afsluiten", "Stop F-licentie")
		go func() {
			for {
				select {
				case <-open.ClickedCh:
					openBrowser(url)
				case a := <-lanInfo:
					lanItem.SetTitle("Tablet/telefoon: " + a)
					lanItem.Show()
				case <-quit.ClickedCh:
					close(quitCh)
					return
				}
			}
		}()
		close(ready)
	}, func() {})
}

func messageBox(title, text string) {
	t, _ := syscall.UTF16PtrFromString(title)
	m, _ := syscall.UTF16PtrFromString(text)
	syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW").Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), 0x10)
}

// openBrowser opent de site in een eigen appvenster (Edge of Chrome in app-modus, zonder adresbalk).
// Zijn die er niet, dan de standaardbrowser.
func openBrowser(u string) {
	var cands []string
	for _, env := range []string{"ProgramFiles(x86)", "ProgramFiles", "LocalAppData"} {
		b := os.Getenv(env)
		if b == "" {
			continue
		}
		cands = append(cands,
			filepath.Join(b, `Microsoft\Edge\Application\msedge.exe`),
			filepath.Join(b, `Google\Chrome\Application\chrome.exe`))
	}
	for _, c := range cands {
		if _, err := os.Stat(c); err != nil {
			continue
		}
		args := []string{"--app=" + u, "--no-first-run", "--no-default-browser-check", "--window-size=1200,860"}
		if dataDir != "" {
			args = append(args, "--user-data-dir="+filepath.Join(dataDir, "venster"))
		}
		if exec.Command(c, args...).Start() == nil {
			return
		}
	}
	_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", u).Start()
}
