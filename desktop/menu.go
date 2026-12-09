package main

import (
	"fmt"
	"strings"

	"github.com/egoist/mygo"
)

func buildAppMenu(baseURL, mode, configPath, dataDir string, openWindow func(path string)) *mygo.Menu {
	navigate := func(win *mygo.Window, routePath string) {
		target := strings.TrimRight(baseURL, "/") + routePath
		if win != nil {
			_ = win.Page().LoadURL(target)
			win.Focus()
			return
		}
		openWindow(routePath)
	}

	modeLabel := fmt.Sprintf("Connected (%s): %s", mode, baseURL)

	return mygo.NewMenu([]*mygo.MenuItem{
		{
			Label: "Lolobase",
			Submenu: []*mygo.MenuItem{
				{
					Label:       "New Window",
					Accelerator: "CmdOrCtrl+Shift+N",
					Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
						openWindow("/")
					},
				},
				mygo.Separator(),
				{
					Label:       "Home",
					Accelerator: "CmdOrCtrl+1",
					Click: func(_ *mygo.MenuItem, win *mygo.Window) {
						navigate(win, "/")
					},
				},
				{
					Label:       "Notes",
					Accelerator: "CmdOrCtrl+2",
					Click: func(_ *mygo.MenuItem, win *mygo.Window) {
						navigate(win, "/_notes")
					},
				},
				{
					Label:       "Today's Daily Note",
					Accelerator: "CmdOrCtrl+Shift+D",
					Click: func(_ *mygo.MenuItem, win *mygo.Window) {
						navigate(win, "/_notes?daily=1")
					},
				},
				{
					Label:       "Kanban Boards",
					Accelerator: "CmdOrCtrl+3",
					Click: func(_ *mygo.MenuItem, win *mygo.Window) {
						navigate(win, "/_kanban")
					},
				},
				{
					Label:       "Knowledge Graph",
					Accelerator: "CmdOrCtrl+4",
					Click: func(_ *mygo.MenuItem, win *mygo.Window) {
						navigate(win, "/_graph")
					},
				},
				{
					Label:       "Search Workspace",
					Accelerator: "CmdOrCtrl+Shift+F",
					Click: func(_ *mygo.MenuItem, win *mygo.Window) {
						navigate(win, "/_search")
					},
				},
				mygo.Separator(),
				{Role: mygo.RoleQuit},
			},
		},
		{
			Label: "Edit",
			Submenu: []*mygo.MenuItem{
				{Role: mygo.RoleUndo},
				{Role: mygo.RoleRedo},
				mygo.Separator(),
				{Role: mygo.RoleCut},
				{Role: mygo.RoleCopy},
				{Role: mygo.RolePaste},
				{Role: mygo.RoleSelectAll},
			},
		},
		{
			Label: "View",
			Submenu: []*mygo.MenuItem{
				{Role: mygo.RoleReload},
				{Role: mygo.RoleForceReload},
				mygo.Separator(),
				{Role: mygo.RoleResetZoom},
				{Role: mygo.RoleZoomIn},
				{Role: mygo.RoleZoomOut},
				mygo.Separator(),
				{Role: mygo.RoleToggleFullScreen},
				{Role: mygo.RoleToggleDevTools},
			},
		},
		{
			Label: "Server",
			Submenu: []*mygo.MenuItem{
				{
					Label:    modeLabel,
					Disabled: true,
				},
				mygo.Separator(),
				{
					Label: "Open in System Browser",
					Click: func(_ *mygo.MenuItem, win *mygo.Window) {
						target := baseURL
						if win != nil && win.Page().URL() != "" {
							target = win.Page().URL()
						}
						_ = mygo.Shell.OpenExternal(target)
					},
				},
				{
					Label: "Edit Desktop Config (desktop.json)...",
					Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
						if configPath != "" {
							_ = mygo.Shell.OpenPath(configPath)
						}
					},
				},
				{
					Label:    "Open Local Data Folder",
					Disabled: dataDir == "",
					Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
						if dataDir != "" {
							_ = mygo.Shell.OpenPath(dataDir)
						}
					},
				},
				mygo.Separator(),
				{
					Label: "Relaunch Lolobase",
					Click: func(_ *mygo.MenuItem, _ *mygo.Window) {
						mygo.App.Relaunch()
						mygo.App.Quit()
					},
				},
			},
		},
	})
}
