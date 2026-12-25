import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, extname } from "node:path";
import { credentialRisk, excludedFromArchive } from "./privacy.ts";
import { formal, structured, inspectMarkup } from "./document-text.ts";
export const documentTypes = [
  ...structured,
  ".md",
  ".markdown",
  ".txt",
  ".pdf",
  ".docx",
  ".pptx",
  ".xlsx",
];
export const byteLimit = 10 * 1024 * 1024;
export function eligibleName(name: string) {
  return (
    documentTypes.includes(extname(name).toLowerCase()) &&
    !/(?:^|[\\/])(?:\.|~|AGENTS\.|SOUL\.|MEMORY\.|CLAUDE\.|SKILL\.|GEMINI\.|profile\.|active\.|interests\.|secrets?\b|private\b|credentials?\b|cache\b|logs?\b|dist\b|build\b|node_modules\b|vendor\b|coverage\b|fixtures?\b|draft\b|tmp\b|recall\b)|(?:^|[.\s_-])(?:draft|private|secret|confidential|tmp|backup|bak)(?=[.\s_-])|私密|机密|保密|草稿|密码|密钥|临时|仅限本地|禁止上传|\p{Cc}/iu.test(
      name,
    )
  );
}
// Inspect the decoded text locally. Never convert the bytes submitted for indexing.
const office = String.raw`import io,sys,zipfile,re,json,xml.etree.ElementTree as xml
visible=[]
checks=[]
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    entries=archive.infolist()
    if archive.comment or len(entries)>3000 or sum(item.file_size for item in entries)>32000000: raise ValueError()
    if len(set(name.casefold() for name in archive.namelist()))!=len(entries): raise ValueError()
    folder={"docx":"word/","pptx":"ppt/","xlsx":"xl/"}[sys.argv[1]]
    if not any(item.filename.startswith(folder) for item in entries): raise ValueError()
    if "[Content_Types].xml" not in archive.namelist(): raise ValueError()
    for item in entries:
        if item.flag_bits&1 or re.search(r"(?:embeddings/|vbaProject|activeX|\.bin$)",item.filename,re.I): raise ValueError()
        if item.is_dir(): continue
        if item.comment or not item.filename.endswith((".xml",".rels")) or ".." in item.filename or item.filename.startswith("/"): raise ValueError()
        if item.filename.endswith((".xml",".rels")):
            raw=archive.read(item)
            raw.decode("utf-8")
            if b"<!DOCTYPE" in raw or b"<!ENTITY" in raw or b"<!--" in raw or b"\x00" in raw: raise ValueError()
            root=xml.fromstring(raw)
            if any(node.get("TargetMode")=="External" for node in root.iter()): raise ValueError()
            checks.append("".join(root.itertext()))
            for node in root.iter():
                for attr,value in node.attrib.items():
                    if not attr.startswith("{http://www.w3.org/XML/1998/namespace}") and value: checks.append(attr.split("}")[-1]+"="+value)
            if item.filename.startswith(folder):
                visible.append("".join(node.text or "" for node in root.iter() if node.tag.split("}")[-1] in ("t","v","f","delText","instrText")))
print(json.dumps(["\n".join(visible),"\n".join(checks)],ensure_ascii=False))
`;
const pdf =
  'ObjC.import("PDFKit");function run(args){const doc=$.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(args[0]));if(!doc||doc.isEncrypted||doc.pageCount>500)throw Error();return ObjC.unwrap(doc.string)||""}';
function extract(bin: string, args: string[], input?: Buffer) {
  return new Promise<string>((resolve, reject) => {
    const proc = execFile(
      bin,
      args,
      {
        timeout: 12000,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" },
      },
      (err, out) => (err ? reject(Error("extract_failed")) : resolve(out)),
    );
    proc.stdin?.on("error", () => {});
    proc.stdin?.end(input);
  });
}
export async function inspectOriginal(
  name: string,
  bytes: Buffer,
  cfg?: import("../shared/index.ts").PctxConfig,
) {
  if (
    excludedFromArchive(name, cfg) ||
    !eligibleName(name) ||
    !bytes.length ||
    bytes.length > byteLimit
  )
    throw Error("unsupported");
  const extension = extname(name).toLowerCase();
  let body: string;
  if (structured.includes(extension)) {
    if (
      bytes.length > 2000000 ||
      /(?:config|settings|profile|manifest|lock|package|credentials|secret|环境|配置)/iu.test(name)
    )
      throw Error("restricted");
    if ([".yaml", ".json", ".yml"].includes(extension)) {
      if (!/(?:report|document|proposal|报告|方案|文档)/iu.test(name)) throw Error("restricted");
      body = formal(new TextDecoder("utf8", { fatal: true }).decode(bytes), extension);
    } else {
      body = await extract("/usr/bin/python3", ["-I", "-c", inspectMarkup, extension], bytes);
    }
    if (
      /<\s*\/?(?:script|iframe|object|embed|img|link|form|style)\b|javascript:|data:|https?:\/\//iu.test(
        body,
      )
    )
      throw Error("restricted");
  } else if (extension === ".pdf") {
    if (
      process.platform !== "darwin" ||
      bytes.toString("ascii", 0, 5) !== "%PDF-" ||
      !/%%EOF\s*$/u.test(bytes.toString("latin1")) ||
      excludedFromArchive(bytes.toString("latin1"), cfg) ||
      /\/(?:JavaScript|OpenAction|EmbeddedFile|Launch|Encrypt|RichMedia|AcroForm|XFA|Filespec|Annots|Metadata|ObjStm|Image|JS|URI)\b|\/[A-Za-z]*#[0-9a-fA-F]{2}/u.test(
        bytes.toString("latin1"),
      )
    )
      throw Error("pdf_unsupported");
    const dir = mkdtempSync(join(tmpdir(), "pctx-check-"));
    try {
      const file = join(dir, "source.pdf");
      writeFileSync(file, bytes, { mode: 0o600 });
      body = await extract("/usr/bin/osascript", ["-l", "JavaScript", "-e", pdf, file]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } else if ([".docx", ".pptx", ".xlsx"].includes(extension)) {
    if (
      bytes.length < 22 ||
      bytes.readUInt32LE(0) !== 0x04034b50 ||
      bytes.readUInt32LE(bytes.length - 22) !== 0x06054b50 ||
      credentialRisk(bytes.toString("latin1"))
    )
      throw Error("invalid_package");
    const decoded = await extract(
      "/usr/bin/python3",
      ["-I", "-c", office, extension.slice(1)],
      bytes,
    );
    const [visible, checks] = JSON.parse(decoded) as [string, string];
    if (excludedFromArchive(checks, cfg)) throw Error("restricted");
    body = visible;
  } else {
    body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (body.startsWith("%PDF-") || /\p{Cc}/u.test(body.replace(/[\n\t\r]/gu, "")))
      throw Error("binary");
  }
  if (
    excludedFromArchive(body, cfg) ||
    /(?:^|\n)\s*(?:private|confidential|derived)\s*:\s*true|^#{0,3}\s*(?:草稿|(?:draft|private|confidential)\b)|pctx-ref-|pctx-v3:|禁止外传|机密|保密|不得上传|禁止转发|仅限内部|仅供内部|https?:\/\/\S+\?/imu.test(
      body,
    )
  )
    throw Error("restricted");
  const feature = body
    .split(/\r?\n/u)
    .map((line) => line.replace(/^[\s#*>-]+/u, "").trim())
    .find((line) => /[\p{L}\p{N}]/u.test(line));
  if (!feature) throw Error("empty");
  return {
    extension: extension === ".markdown" ? ".md" : extension,
    body,
    feature: Array.from(feature).slice(0, 48).join(""),
  };
}
