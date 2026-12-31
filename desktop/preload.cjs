const { contextBridge, ipcRenderer, webUtils } = require("electron");
contextBridge.exposeInMainWorld("desktop", {
  setTheme: (choice) => ipcRenderer.invoke("appearance", choice),
  chooseSource: (kind) => ipcRenderer.invoke("choose-source", kind),
  exportProject: (id, ext, name) =>
    ipcRenderer.invoke("export-project", id, ext, name),
  campusFetchPdf: (editionId, url, title, opts) =>
    ipcRenderer.invoke("campus-fetch-pdf", editionId, url, title, opts || {}),
  campusOpenPortal: (url, label) =>
    ipcRenderer.invoke("campus-open-portal", url, label),
  campusOpenExternal: (url) =>
    ipcRenderer.invoke("campus-open-external", url),
  campusOpenExternalAndWatch: (editionId, url, opts) =>
    ipcRenderer.invoke(
      "campus-open-external-and-watch",
      editionId,
      url,
      opts || {},
    ),
  campusCancelWatch: () => ipcRenderer.invoke("campus-cancel-watch"),
  getCampusDomains: () => ipcRenderer.invoke("get-campus-domains"),
  getCampusSettings: () => ipcRenderer.invoke("get-campus-settings"),
  setCampusProxyMode: (directProxy) =>
    ipcRenderer.invoke("set-campus-proxy-mode", Boolean(directProxy)),
  clearCampusSession: () => ipcRenderer.invoke("clear-campus-session"),
  getFilePath: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
});
