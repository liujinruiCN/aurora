import { contextBridge } from 'electron'
contextBridge.exposeInMainWorld('aurora', {})
