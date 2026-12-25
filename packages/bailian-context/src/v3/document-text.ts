import { parseDocument } from "yaml";
export const structured = [
  ".html",
  ".htm",
  ".svg",
  ".mmd",
  ".mermaid",
  ".json",
  ".yaml",
  ".yml",
  ".zip",
];
export function formal(text: string, extension: string) {
  if (
    /(?:password|secret|token|api.?key|credential|cookie|auth|endpoint|config|private.?key|环境变量|密钥|密码)/iu.test(
      text,
    )
  )
    throw Error("restricted");
  const read = () => {
    const document = parseDocument(text, { schema: "core", strict: true });
    if (document.errors.length || document.warnings.length) throw Error("invalid_document");
    return document.toJS({ maxAliasCount: 0 });
  };
  const data = extension === ".json" ? JSON.parse(text) : read();
  if (
    !data ||
    Object.keys(data).sort().join(",") !== "body,title" ||
    ![data.title, data.body].every((value) => typeof value === "string" && !!value.trim())
  )
    throw Error("invalid_document");
  return data.title + "\n" + data.body;
}
// Only plain text leaves the machine. No rendering, resource loading or extraction to disk.
export const inspectMarkup = String.raw`import io,sys,zipfile,re,stat
from html.parser import HTMLParser
class Reader(HTMLParser):
    def __init__(self,svg):
        super().__init__()
        self.lines=[]
        self.svg=svg
    def handle_starttag(self,tag,attrs):
        allowed="svg g rect path circle ellipse line polyline polygon text tspan title desc defs marker" if self.svg else "html head title meta body main article section header footer h1 h2 h3 h4 h5 h6 div span b i em strong p pre code br hr ul ol li table caption thead tbody tfoot tr th td blockquote"
        if tag not in allowed.split(): raise ValueError()
        for key,value in attrs:
            if key.startswith("on") or key in ("src","href","style","http-equiv","xlink:href","action","srcset") or re.search(r"(?:url\s*\(|javascript:|data:|://|//)",value or "",re.I) and not (key=="xmlns" and value=="http://www.w3.org/2000/svg"): raise ValueError()
        if tag in ("th","td"): self.lines.append(" | ")
        elif self.svg and tag not in ("text","tspan"): self.lines.append("\n["+tag+"] ")
        elif tag in ("br","tr","p","div","li","section","h1","h2","h3","h4"): self.lines.append("\n")
    def handle_data(self,data): self.lines.append(data)
    def handle_decl(self,decl):
        if decl.lower()!="doctype html": raise ValueError()
def extract(ext,raw):
    text=raw.decode("utf-8-sig")
    if re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f]|<!ENTITY|<\?|javascript:|data:|(?:https?:)?//(?!www.w3.org/2000/svg)",text,re.I): raise ValueError()
    if ext in (".html",".htm",".svg"):
        parser=Reader(ext==".svg")
        parser.feed(text)
        parser.close()
        if not any(re.search(r"\w",line) for line in parser.lines if not line.startswith("\n[")): raise ValueError()
        return "".join(parser.lines)
    if ext in (".mmd",".mermaid"):
        if not re.match(r"\s*(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|gantt|pie|mindmap)\b",text) or re.search(r"%%|\b(?:click|link|callback|href)\b|<\w",text,re.I): raise ValueError()
    elif ext not in (".md",".txt",".markdown"): raise ValueError()
    return text
raw=sys.stdin.buffer.read()
if sys.argv[1]!=".zip": print(extract(sys.argv[1],raw))
else:
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        entries=archive.infolist()
        if not 0<len(entries)<=32 or archive.comment or sum(entry.file_size for entry in entries)>2000000: raise ValueError()
        seen=set()
        for entry in entries:
            name=entry.filename
            if name!=entry.orig_filename or not re.fullmatch(r"[\w -]{1,100}\.[a-zA-Z]+",name) or name.casefold() in seen or re.search("secret|private|draft|credential|config|password|机密|草稿|私密|密码",name,re.I): raise ValueError()
            if entry.extra or entry.comment or entry.flag_bits&1 or entry.compress_type not in (0,8) or entry.file_size>50*entry.compress_size or stat.S_IFMT(entry.external_attr>>16) not in (0,stat.S_IFREG): raise ValueError()
            seen.add(name.casefold())
            print(extract("."+name.split(".")[-1].lower(),archive.read(entry)))`;
