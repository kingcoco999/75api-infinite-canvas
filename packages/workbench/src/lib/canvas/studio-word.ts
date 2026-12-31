import { unzipSync } from "fflate";

const invalid = () => new Error("Word 文档损坏、加密或格式不支持，请另存为 DOCX");
const utf16 = new TextDecoder("utf-16le");

// WordprocessingML: keep paragraphs and table rows in reading order, never load external resources.
function docxText(data: Uint8Array) {
    const part = "word/document.xml";
    const xml = unzipSync(data, { filter: entry => entry.name === part })[part];
    if (!xml) throw invalid();
    const text = xml[0] === 0xff ? utf16.decode(xml) : new TextDecoder().decode(xml);
    if (/<!DOCTYPE/i.test(text)) throw invalid();
    const doc = new DOMParser().parseFromString(text, "application/xml");
    const ns = doc.documentElement.namespaceURI;
    if (!ns || doc.documentElement.localName !== "document" || doc.querySelector("parsererror")) throw invalid();
    const lines: string[] = [];
    for (const p of doc.getElementsByTagNameNS(ns, "p")) {
        const parts: string[] = [];
        for (const el of p.getElementsByTagNameNS(ns, "*")) {
            if (el.localName === "t") parts.push(el.textContent ?? "");
            if (el.localName === "tab") parts.push("\t");
            if (el.localName === "br" || el.localName === "cr") parts.push("\n");
        }
        lines.push(parts.join(""));
    }
    return lines.join("\n");
}

// Read only the streams needed for the main story of a Word 97-2003 compound document.
function compound(data: Uint8Array) {
    const view = (a: Uint8Array) => new DataView(a.buffer, a.byteOffset, a.byteLength);
    const header = view(data);
    if (header.getUint32(0) !== 0xd0cf11e0 || header.getUint32(4) !== 0xa1b11ae1) throw invalid();
    const size = 2 ** header.getUint16(30, true);
    if ((size !== 512 && size !== 4096) || header.getUint16(32, true) !== 6) throw invalid();
    const sector = (id: number) => {
        if (id < 0 || (id + 2) * size > data.length) throw invalid();
        return data.subarray((id + 1) * size, (id + 2) * size);
    };
    const fat: DataView[] = [];
    const readFatIds = (v: DataView, start: number, end: number) => {
        for (let i = start; i < end; i += 4) {
            const id = v.getInt32(i, true);
            if (id >= 0) fat.push(view(sector(id)));
        }
    };
    readFatIds(header, 76, 512);
    const seen = new Set<number>();
    for (let id = header.getInt32(68, true); id >= 0;) {
        if (seen.has(id)) throw invalid();
        seen.add(id);
        const more = view(sector(id));
        readFatIds(more, 0, size - 4);
        id = more.getInt32(size - 4, true);
    }
    const next = (id: number) => fat[Math.floor(id * 4 / size)].getInt32(id * 4 % size, true);
    function chain(id: number, length = data.length, mini?: { table: DataView; pool: Uint8Array }) {
        const visited = new Set<number>();
        const chunks: Uint8Array[] = [];
        let total = 0;
        while (id >= 0 && total < length) {
            if (visited.has(id)) throw invalid();
            visited.add(id);
            const chunk = mini ? mini.pool.subarray(id * 64, (id + 1) * 64) : sector(id);
            if (!chunk.length) throw invalid();
            chunks.push(chunk);
            total += chunk.length;
            id = mini ? mini.table.getInt32(id * 4, true) : next(id);
        }
        const out = new Uint8Array(total);
        let offset = 0;
        for (const c of chunks) { out.set(c, offset); offset += c.length; }
        return out.subarray(0, length);
    }
    const dir = chain(header.getInt32(48, true));
    const entries = view(dir);
    const root = () => chain(entries.getInt32(116, true), entries.getUint32(120, true));
    let mini: { table: DataView; pool: Uint8Array } | undefined;
    return (name: string) => {
        for (let at = 128; at + 128 <= dir.length; at += 128) {
            if (dir[at + 66] !== 2) continue;
            const len = entries.getUint16(at + 64, true);
            if (len < 2 || len > 64 || utf16.decode(dir.subarray(at, at + len - 2)) !== name) continue;
            const start = entries.getInt32(at + 116, true), bytes = entries.getUint32(at + 120, true);
            if (bytes >= header.getUint32(56, true)) return chain(start, bytes);
            mini ??= { table: view(chain(header.getInt32(60, true))), pool: root() };
            return chain(start, bytes, mini);
        }
        throw invalid();
    };
}

function docText(data: Uint8Array) {
    const stream = compound(data);
    const word = stream("WordDocument");
    const fib = new DataView(word.buffer, word.byteOffset, word.length);
    const flags = fib.getUint16(10, true);
    if (fib.getUint16(0, true) !== 0xa5ec || (flags & 0x8100)) throw invalid();
    const table = stream(flags & 0x200 ? "1Table" : "0Table");
    const clx = new DataView(table.buffer, table.byteOffset + fib.getUint32(0x1a2, true), fib.getUint32(0x1a6, true));
    const end = fib.getUint32(76, true);
    let at = 0;
    while (clx.getUint8(at) === 1) at += 3 + clx.getUint16(at + 1, true);
    if (clx.getUint8(at) !== 2 || end > word.length) throw invalid();
    const count = (clx.getUint32(at + 1, true) - 4) / 12;
    at += 5;
    if (!Number.isInteger(count) || count < 0 || at + count * 12 + 4 > clx.byteLength) throw invalid();
    const ansi = new TextDecoder("windows-1252"), pieces: string[] = [];
    for (let i = 0; i < count; i++) {
        const cp = clx.getUint32(at + i * 4, true);
        if (cp >= end) break;
        const length = Math.min(end, clx.getUint32(at + (i + 1) * 4, true)) - cp;
        const fc = clx.getUint32(at + (count + 1) * 4 + i * 8 + 2, true);
        const compressed = !!(fc & 0x40000000);
        const from = (fc & 0x3fffffff) / (compressed ? 2 : 1);
        const to = from + length * (compressed ? 1 : 2);
        if (length < 0 || to > word.length) throw invalid();
        pieces.push((compressed ? ansi : utf16).decode(word.subarray(from, to)));
    }
    return pieces.join("").replace(/\x13[^\x14\x15]*[\x14\x15]/g, "").replace(/[\r\v\f]/g, "\n")
        .replace(/\x07/g, "\t").replace(/[\x00-\x08\x0e-\x1f]/g, "");
}

export function readWord(data: Uint8Array) {
    try {
        return data[0] === 0x50 && data[1] === 0x4b ? docxText(data) : docText(data);
    } catch { throw invalid(); }
}
