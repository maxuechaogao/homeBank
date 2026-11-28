/**
 * Preload：向渲染进程暴露 14 个本体 action_id 作为调用通道
 * 参数名使用本体 field_id（由调用方保证）
 */
const { contextBridge, ipcRenderer } = require('electron');
const onto = require('../shared/ontology');

const api = {};
for (const actionId of onto.sets.action) {
  api[actionId] = (payload) => ipcRenderer.invoke(actionId, payload);
}
api.getOntologyVersion = () => onto.version;

contextBridge.exposeInMainWorld('familyBankApi', api);
