package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"strings"

	"github.com/egoist/mygo"
)

func main() {
	cli := parseCLIFlags()

	mygo.App.SetName("Lolobase")
	mygo.App.SetVersion("0.1.0")

	if !mygo.App.RequestSingleInstanceLock() {
		return
	}

	configPath, err := DefaultConfigPath()
	if err != nil {
		log.Fatalf("unable to resolve desktop config path: %v", err)
	}
	baseCfg, err := LoadOrInitConfig(configPath)
	if err != nil {
		log.Printf("warning: falling back to default desktop config: %v", err)
		baseCfg = DefaultDesktopConfig()
	}

	cfg, err := ResolveEffectiveConfig(baseCfg, os.Getenv, cli)
	if err != nil {
		showFatalAndExit("Invalid Desktop Configuration", err.Error())
		return
	}

	var (
		localSrv  *LocalServer
		targetURL string
		dataDir   string
	)

	if cfg.Mode == ModeRemote {
		targetURL = cfg.RemoteURL
	} else {
		exePath, _ := os.Executable()
		cwd, _ := os.Getwd()
		projectDir, discoverErr := DiscoverLocalProjectDir(cfg.ProjectDir, exePath, cwd)
		if discoverErr != nil {
			showFatalAndExit(
				"Lolobase Server Not Found",
				fmt.Sprintf("%v\n\nTip: You can also point Lolobase Desktop at a remote/Proxmox server by setting \"mode\": \"remote\" and \"remoteUrl\" in:\n%s", discoverErr, configPath),
			)
			return
		}

		dataDir = cfg.DataDir
		if dataDir == "" {
			dataDir, err = DefaultDataDir()
			if err != nil {
				showFatalAndExit("Data Directory Error", err.Error())
				return
			}
		}

		localSrv, err = StartLocalServer(context.Background(), cfg, projectDir, dataDir)
		if err != nil {
			showFatalAndExit("Unable to Start Local Lolobase Server", err.Error())
			return
		}
		targetURL = localSrv.URL
	}

	defer func() {
		if localSrv != nil {
			_ = localSrv.Stop()
		}
	}()

	var primaryWin *mygo.Window

	openWindow := func(routePath string) *mygo.Window {
		cleanPath := routePath
		if !strings.HasPrefix(cleanPath, "/") {
			cleanPath = "/" + cleanPath
		}
		fullURL := strings.TrimRight(targetURL, "/") + cleanPath

		opts := mygo.WindowOptions{
			Title:     "Lolobase",
			URL:       fullURL,
			Width:     1400,
			Height:    900,
			MinWidth:  960,
			MinHeight: 640,
		}
		if primaryWin == nil {
			opts.StateKey = "main"
		}

		win := mygo.NewWindow(opts)
		win.Page().SetWindowOpenHandler(func(req mygo.WindowOpenRequest) *mygo.WindowOptions {
			if req.URL == "" {
				return nil
			}
			if !IsSameOrigin(targetURL, req.URL) {
				_ = mygo.Shell.OpenExternal(req.URL)
				return nil
			}
			return &mygo.WindowOptions{
				Title:     "Lolobase",
				URL:       req.URL,
				Width:     1280,
				Height:    820,
				MinWidth:  840,
				MinHeight: 560,
			}
		})

		if primaryWin == nil {
			primaryWin = win
			win.OnClosed(func() {
				if primaryWin == win {
					primaryWin = nil
				}
			})
		}

		return win
	}

	mygo.App.OnSecondInstance(func(_ []string, _ string) {
		if primaryWin != nil {
			if primaryWin.IsMinimized() {
				primaryWin.Restore()
			}
			primaryWin.Show()
			primaryWin.Focus()
			return
		}
		openWindow("/")
	})

	mygo.App.OnActivate(func(hasVisibleWindows bool) {
		if !hasVisibleWindows {
			openWindow("/")
		}
	})

	mygo.App.OnQuit(func() {
		if localSrv != nil {
			_ = localSrv.Stop()
		}
	})

	mygo.App.WhenReady(func() {
		menu := buildAppMenu(targetURL, cfg.Mode, configPath, dataDir, func(path string) {
			openWindow(path)
		})
		mygo.App.SetMenu(menu)
		openWindow("/")
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func parseCLIFlags() CLIOptions {
	var opts CLIOptions
	flag.StringVar(&opts.URL, "url", "", "Remote Lolobase URL (switches to remote mode, e.g. http://192.168.0.145:3000)")
	flag.StringVar(&opts.Mode, "mode", "", "Desktop mode: local or remote")
	flag.IntVar(&opts.Port, "port", 0, "Local server port override (0 = auto)")
	flag.StringVar(&opts.ProjectDir, "project-dir", "", "Path to built Lolobase server directory")
	flag.StringVar(&opts.DataDir, "data-dir", "", "Path to local SurrealKV & assets data directory")
	flag.Parse()
	return opts
}

func showFatalAndExit(title, message string) {
	log.Printf("%s: %s", title, message)
	mygo.App.WhenReady(func() {
		mygo.Dialog.Error(title, message)
		mygo.App.Quit()
	})
	_ = mygo.App.Run()
}
