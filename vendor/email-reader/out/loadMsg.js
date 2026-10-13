"use strict";
const vscode = require("vscode");
const { parseMsg } = require("./msgParser");
async function loadMsg(uri) {
    return parseMsg(Buffer.from(await vscode.workspace.fs.readFile(uri)), await vscode.workspace.fs.stat(uri));
}
exports.default = loadMsg;
