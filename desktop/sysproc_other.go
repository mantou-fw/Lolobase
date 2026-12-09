//go:build !windows

package main

import "os/exec"

func configureChildProcess(cmd *exec.Cmd) {
	// No console window hiding required on macOS/Linux.
	_ = cmd
}
