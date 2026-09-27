"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.default = parse;
const path = require("path");
const loadEml_1 = require("./loadEml");
const loadMsg_1 = require("./loadMsg");
function parse(uri) {
    return __awaiter(this, void 0, void 0, function* () {
        const extension = path.extname(uri.path).substr(1).toLowerCase();
        switch (extension) {
            case 'eml': {
                return (0, loadEml_1.default)(uri);
            }
            case 'msg': {
                return (0, loadMsg_1.default)(uri);
            }
            default: {
                throw new Error(`Attempt to obtain email file with invalid extension ${extension}.`);
            }
        }
    });
}
