//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"runtime"
)

func platformMain(port int, runApp func() error) {
	if err := runApp(); err != nil {
		fmt.Println()
		fmt.Println("FOUT:", err)
		os.Exit(1)
	}
}

func openBrowser(u string) {
	if runtime.GOOS == "darwin" {
		_ = exec.Command("open", u).Start()
		return
	}
	_ = exec.Command("xdg-open", u).Start()
}
