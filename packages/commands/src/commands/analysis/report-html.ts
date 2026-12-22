import { parse, type DefaultTreeAdapterMap } from "parse5";
import { BailianError, ExitCode } from "bailian-cli-core";

const tags = new Set(
  (
    "html head body meta title style main header footer article section aside div span " +
    "h1 h2 h3 h4 h5 h6 p strong b i em small sub sup mark abbr time address pre code blockquote br hr wbr " +
    "ul ol li dl dt dd table caption colgroup col thead tbody tfoot tr th td figure figcaption"
  ).split(" "),
);
const attributes =
  /^(?:lang|dir|title|class|style|id|role|scope|colspan|rowspan|span|datetime|aria-[a-z-]+)$/;
function invalid(): never {
  throw new BailianError(
    "Expected a complete, offline, static HTML report. No file saved. / 需要完整、无外部资源的静态 HTML 报告，未保存文件。",
    ExitCode.GENERAL,
  );
}
// Accept a passive CSS subset. Reject escapes, imports, resource loaders and obfuscation.
// Validation only: never reserialize or repair the model's document.
function checkStyle(css: string) {
  const unsafe =
    /\\|@(?!(?:media|page)\b)|(?:url|src|image(?:-set)?|cross-fade|paint|element|expression)\s*\(|-moz-binding|behavior\s*:/i;
  if (unsafe.test(css) || unsafe.test(css.replace(/\/\*[\s\S]*?\*\//g, ""))) invalid();
}
function visit(node: DefaultTreeAdapterMap["node"], depth: number) {
  if (depth > 80) invalid();
  if ("tagName" in node) {
    if (node.namespaceURI !== "http://www.w3.org/1999/xhtml" || !tags.has(node.tagName)) invalid();
    if (node.tagName === "meta") {
      const values = Object.fromEntries(node.attrs.map((attr) => [attr.name, attr.value]));
      if (
        !(
          (node.attrs.length === 1 && /^utf-8$/i.test(values.charset ?? "")) ||
          (node.attrs.length === 2 &&
            values.name?.toLowerCase() === "viewport" &&
            typeof values.content === "string")
        )
      )
        invalid();
    } else {
      for (const attr of node.attrs) {
        if (!attributes.test(attr.name)) invalid();
        if (attr.name === "style") checkStyle(attr.value);
      }
    }
    if (node.tagName === "style") {
      for (const child of node.childNodes) if ("value" in child) checkStyle(child.value);
    }
  }
  if ("childNodes" in node) for (const child of node.childNodes) visit(child, depth + 1);
}
export function staticDocument(content: string) {
  if (
    !/^\s*<!doctype html>\s*<html\b/i.test(content) ||
    !/<\/body>\s*<\/html>\s*$/i.test(content) ||
    !/<meta\s+charset=["']?utf-8["']?\s*\/?>/i.test(content.slice(0, 1024)) ||
    content.includes("\0") ||
    content.includes("\u001b")
  )
    invalid();
  const document = parse(content, { onParseError: invalid });
  visit(document, 0);
  const root = document.childNodes.find((node) => "tagName" in node && node.tagName === "html");
  if (
    !root ||
    !("tagName" in root) ||
    !root.childNodes.some(
      (node) =>
        "tagName" in node &&
        node.tagName === "body" &&
        node.childNodes.some((child) => "tagName" in child),
    )
  )
    invalid();
  return content;
}
