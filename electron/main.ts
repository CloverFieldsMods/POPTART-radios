import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  shell,
  type MenuItemConstructorOptions,
} from "electron";
import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { createPopStudioServer, type PopStudioServerHandle } from "../server/app.ts";

app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");

let mainWindow: BrowserWindow | null = null;
let serverHandle: PopStudioServerHandle | null = null;
let serverUrl = "";

function loadDesktopEnv(): string {
  const userDataDir = app.getPath("userData");
  fs.mkdirSync(userDataDir, { recursive: true });

  const starterExamplePath = path.join(userDataDir, ".env.example");
  if (!fs.existsSync(starterExamplePath)) {
    fs.writeFileSync(
      starterExamplePath,
      [
        "# Rename a copy of this file to .env and add your Gemini API key",
        "# OR set POP_STUDIO_API_URL to your deployed POP Studio backend URL.",
        'GEMINI_API_KEY=""',
        '# POP_STUDIO_API_URL="https://your-pop-studio-deployment.vercel.app"',
        "",
      ].join("\n"),
      "utf8",
    );
  }

  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const candidateEnvPaths = [
    path.join(userDataDir, ".env"),
    ...(portableDir ? [path.join(portableDir, ".env")] : []),
    ...(app.isPackaged ? [path.join(path.dirname(process.execPath), ".env")] : []),
    path.resolve(__dirname, "../.env"),
  ];

  for (const envPath of candidateEnvPaths) {
    if (fs.existsSync(envPath)) {
      dotenv.config({ path: envPath, override: false });
    }
  }

  return userDataDir;
}

function getAppIconPath(): string | undefined {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, "build", "icon.ico"),
        path.join(app.getAppPath(), "build", "icon.png"),
      ]
    : [
        path.resolve(__dirname, "../build/icon.ico"),
        path.resolve(__dirname, "../build/icon.png"),
      ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function buildDesktopMenu(userDataDir: string): Menu {
  const template: MenuItemConstructorOptions[] = [
    {
      label: "POP Studio",
      submenu: [
        {
          label: "Open Config Folder (.env)",
          click: () => {
            void shell.openPath(userDataDir);
          },
        },
        { type: "separator" },
        {
          label: "Reload Station",
          accelerator: "CmdOrCtrl+R",
          click: () => {
            mainWindow?.webContents.reload();
          },
        },
        {
          label: "Toggle Full Screen",
          accelerator: "F11",
          click: () => {
            if (mainWindow) {
              mainWindow.setFullScreen(!mainWindow.isFullScreen());
            }
          },
        },
        { type: "separator" },
        { role: "quit", label: "Exit POP Studio" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" as const }]),
      ],
    },
  ];

  return Menu.buildFromTemplate(template);
}

async function createDesktopWindow(userDataDir: string): Promise<void> {
  const distDir = app.isPackaged
    ? path.join(app.getAppPath(), "dist")
    : path.resolve(__dirname, "../dist");

  if (!serverHandle) {
    serverHandle = await createPopStudioServer({
      port: 0,
      host: "127.0.0.1",
      distDir,
      enableViteDev: false,
    });
    serverUrl = `http://127.0.0.1:${serverHandle.port}`;
  }

  Menu.setApplicationMenu(buildDesktopMenu(userDataDir));

  const win = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 920,
    minHeight: 640,
    title: "POP Studio",
    backgroundColor: "#0b0c10",
    autoHideMenuBar: true,
    icon: getAppIconPath(),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://") || url.startsWith("http://")) {
      void shell.openExternal(url);
    }
    return { action: "deny" };
  });

  win.webContents.on("will-navigate", (event, targetUrl) => {
    if (!targetUrl.startsWith(serverUrl)) {
      event.preventDefault();
      if (targetUrl.startsWith("https://") || targetUrl.startsWith("http://")) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  win.on("closed", () => {
    mainWindow = null;
  });

  mainWindow = win;
  await win.loadURL(serverUrl);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    const userDataDir = loadDesktopEnv();

    ipcMain.handle("pop-studio:open-config-folder", async () => {
      return shell.openPath(userDataDir);
    });

    await createDesktopWindow(userDataDir);

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        void createDesktopWindow(userDataDir);
      }
    });
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit();
    }
  });

  app.on("before-quit", () => {
    if (serverHandle) {
      const handle = serverHandle;
      serverHandle = null;
      void handle.close();
    }
  });
}
