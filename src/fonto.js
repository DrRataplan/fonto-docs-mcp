import { parseXmlDocument } from "slimdom";
import fontoxpath from "fontoxpath";

const {
  evaluateXPathToString,
  evaluateXPathToStrings,
  evaluateXPathToNodes,
} = fontoxpath;

const BASE = "https://documentation.fontoxml.com";
const HEADERS = {
  "User-Agent": "fonto-docs-mcp/0.1.0 (+https://fonto-docs.elliat.nl/)",
  "Referer": BASE + "/",
  "Accept": "application/xml,text/xml,*/*",
};

// Shorthand helpers — always called with an element as context
const str  = (expr, node) => evaluateXPathToString(expr, node);
const strs = (expr, node) => evaluateXPathToStrings(expr, node);
const nodes = (expr, node) => evaluateXPathToNodes(expr, node);

// ---------------------------------------------------------------------------
// Render diagnostics — structured JSON on stdout with an explicit `severity`
// field, which the Cloud Logging agent on Cloud Run records as WARNING.
// ---------------------------------------------------------------------------

// Set while xmlToMarkdown renders (rendering is synchronous), so nested
// helpers can attribute warnings to the page being rendered.
let renderContext = null;

function logWarning(event) {
  console.log(JSON.stringify({
    severity: "WARNING",
    timestamp: new Date().toISOString(),
    ...renderContext,
    ...event,
  }));
}

// Warns when a renderer skips an element that carries text — i.e. when
// content would be silently dropped from the rendered page. Elements without
// text (images, empty containers) are ignored to keep the signal useful.
function warnSkippedElement(node, context) {
  const text = str(".", node).replace(/\s+/g, " ").trim();
  if (!text) return;
  logWarning({
    type: "element_skipped",
    element: node.localName,
    parent: node.parentNode?.localName,
    context,
    text: text.slice(0, 200),
  });
}

function warnUnhandledChildren(node, handled, context) {
  for (const child of nodes("*", node)) {
    if (!handled.has(child.localName)) warnSkippedElement(child, context);
  }
}

// Maps a code block's language attribute to a Markdown fence info string.
// API pages use <code-block language="javascript">; DITA-style codeblocks use
// xml:lang="x-code-ts" — the x-code- prefix is dropped, and "other"
// (deliberately unspecified) renders as a plain fence.
function codeLanguage(node) {
  const lang = (str("@language", node) || str("@xml:lang", node)).replace(/^x-code-/, "").trim();
  return lang === "other" ? "" : lang;
}

// A page rendering to nothing but its `# title` / `Source:` header means the
// renderer found no content it knows how to render (e.g. <operation> pages,
// which are neither <type> nor DITA) — warn so it shows up in the logs.
function warnIfEmptyRender(markdown) {
  const hasContent = markdown.split("\n").some(line => {
    const t = line.trim();
    return t !== "" && !t.startsWith("#") && !t.startsWith("Source:");
  });
  if (!hasContent) logWarning({ type: "empty_page", message: "page rendered to an empty body (only the title/source header)" });
}

function renderInline(node) {
  let result = "";
  for (const child of nodes("node()", node)) {
    if (child.nodeType === 3) {
      result += child.nodeValue || "";
    } else if (child.localName === "codeph" || child.localName === "filepath" || child.localName === "varname" || child.localName === "code-phrase") {
      result += `\`${str(".", child)}\``;
    } else if (child.localName === "b") {
      result += `**${renderInline(child)}**`;
    } else if (child.localName === "link") {
      const href = str("@reference", child);
      const text = renderInline(child).trim();
      if (!href) result += text;
      else if (/^https?:\/\//.test(href) || href.startsWith("mailto:")) result += `[${text}](${href})`;
      else result += `[${text}](${BASE}${href})`;
    } else if (child.localName === "xref") {
      const href = str("@href", child);
      const text = renderInline(child).trim() || href;
      if (!href) result += text;
      else if (/^https?:\/\//.test(href) || href.startsWith("mailto:")) result += `[${text}](${href})`;
      else result += `[${text}](${BASE}${href})`;
    } else {
      result += str(".", child);
    }
  }
  return result.trim();
}

function renderNote(note, lines) {
  const paras = nodes("p", note);
  const texts = (paras.length ? paras.map(p => renderInline(p)) : [renderInline(note)]).filter(Boolean);
  if (!texts.length) return;
  lines.push("> **Note**");
  for (const t of texts) lines.push(`> ${t}`);
  lines.push("");
}

// Renders a DITA CALS <table> (as opposed to the simpler <simpletable>): a
// <tgroup> with <colspec>s, a <thead>, and a <tbody>, all keyed by colname.
// Some tables have an extra caption-like header row whose single <entry>
// spans every column (namest/nameend) — that row becomes a bold line above
// the table instead of a mangled Markdown header.
function renderCalsTable(table, lines) {
  const tgroup = nodes("tgroup", table)[0];
  if (!tgroup) return;
  const colspecs = nodes("colspec", tgroup);
  const cols = parseInt(str("@cols", tgroup), 10) || colspecs.length || 0;
  if (!cols) return;

  const colIndex = new Map(); // colname -> 1-based column index
  colspecs.forEach((cs, i) => {
    const name = str("@colname", cs);
    const num = parseInt(str("@colnum", cs), 10) || (i + 1);
    if (name) colIndex.set(name, num);
  });

  const cellText = entry => {
    const paras = nodes("p", entry);
    const text = paras.length ? paras.map(p => renderInline(p)).join(" ") : renderInline(entry);
    return text.replace(/\r?\n/g, " ").replace(/\|/g, "\\|").trim();
  };

  const rowCells = row => {
    const cells = new Array(cols).fill("");
    let next = 1;
    for (const entry of nodes("entry", row)) {
      const nameSt = str("@namest", entry);
      const nameEnd = str("@nameend", entry) || nameSt;
      const colName = str("@colname", entry);
      let start = nameSt ? colIndex.get(nameSt) : colName ? colIndex.get(colName) : null;
      let end = nameEnd ? colIndex.get(nameEnd) : start;
      if (!start) { start = next; end = start; }
      next = end + 1;
      if (start >= 1 && start <= cols) cells[start - 1] = cellText(entry);
    }
    return cells;
  };

  const theadRows = nodes("thead/row", tgroup);
  const bodyRows = nodes("tbody/row", tgroup);
  if (!theadRows.length && !bodyRows.length) return;

  let headerCells = null;
  for (const row of theadRows) {
    const cells = rowCells(row);
    if (cells.filter(Boolean).length >= cols) headerCells = cells;
    else if (cells.some(Boolean)) { lines.push(`**${cells.filter(Boolean).join(" ")}**`); lines.push(""); }
  }
  if (!headerCells) headerCells = new Array(cols).fill("");

  lines.push("| " + headerCells.map(c => c || " ").join(" | ") + " |");
  lines.push("| " + headerCells.map(() => "---").join(" | ") + " |");
  for (const row of bodyRows) {
    lines.push("| " + rowCells(row).map(c => c || " ").join(" | ") + " |");
  }
  lines.push("");
}

function renderStentry(entry) {
  const paras = nodes("p", entry);
  if (paras.length) return paras.map(p => renderInline(p)).join(" ").trim();
  return renderInline(entry);
}

function renderSimpletable(table, lines) {
  const headerEntries = nodes("sthead/stentry", table);
  const dataRows = nodes("strow", table);
  if (!headerEntries.length && !dataRows.length) return;
  if (headerEntries.length) {
    lines.push("| " + headerEntries.map(e => renderStentry(e)).join(" | ") + " |");
    lines.push("| " + headerEntries.map(() => "---").join(" | ") + " |");
  }
  for (const row of dataRows) {
    const entries = nodes("stentry", row);
    lines.push("| " + entries.map(e => renderStentry(e)).join(" | ") + " |");
  }
  lines.push("");
}

function renderDescriptionInto(descNode, lines, context = "description") {
  for (const child of nodes("*", descNode)) {
    if (child.localName === "paragraph") {
      lines.push(renderInline(child));
      lines.push("");
    } else if (child.localName === "list") {
      for (const item of nodes("list-item", child)) {
        const paras = nodes("paragraph", item);
        const text = paras.length ? paras.map(p => renderInline(p)).join(" ") : renderInline(item);
        if (text) lines.push(`- ${text}`);
      }
      lines.push("");
    } else if (child.localName === "heading") {
      const t = renderInline(child);
      if (t) { lines.push(`**${t}**`); lines.push(""); }
    } else if (child.localName === "table") {
      renderCalsTable(child, lines);
    } else if (child.localName !== "codeblock" && child.localName !== "code-block") {
      // codeblocks are rendered under Examples; anything else is dropped
      warnSkippedElement(child, context);
    }
  }
}

// Renders a <type> with <members> as an inline object type signature: { a: string; b: number }
function renderInlineObjectType(typeNode) {
  const props = nodes("members/type", typeNode).map(sm => {
    const smRestrict = nodes("restrict", sm)[0];
    const base = str("restrict/type/@base", sm) || str("restrict/@type", sm);
    let smType;
    if (base === "type-literal" && nodes("members/type", sm).length) smType = renderInlineObjectType(sm);
    else smType = smRestrict ? renderTypeFromRestrict(smRestrict) : "unknown";
    const smName = str("name", sm) || str("(restrict//name)[1]", sm);
    return smName && smName !== smType ? `${smName}: ${smType}` : smType;
  });
  return `{ ${props.join("; ")} }`;
}

// Renders one member <type> (instance or static): name heading, kind/type, parameters, return, description
function renderMember(member, lines) {
  const mName = str("name", member);
  if (!mName) { warnSkippedElement(member, "members"); return; }

  lines.push(`### \`${mName}\``);

  // Type/kind from restrict
  const base = str("restrict/type/@base", member);
  const subMembers = nodes("members/type", member);
  if (base === "type-literal" && subMembers.length) {
    // Render inline object type signature instead of bare "type-literal"
    lines.push(`**Type:** \`${renderInlineObjectType(member)}\``);
    lines.push("");
  } else if (base) {
    lines.push(`*${base}*`);
  }

  // Referenced type name (e.g. extends Notifier)
  const refType = str("restrict/type/name", member);
  if (refType && refType !== mName) lines.push(`*${refType}*`);

  // Parameters
  const args = nodes("arguments/type", member);
  if (args.length) {
    lines.push("");
    lines.push("**Parameters:**");
    for (const arg of args) {
      const argRestrictNode = nodes("restrict", arg)[0];
      const typeStr = argRestrictNode ? renderTypeFromRestrict(argRestrictNode) : "";
      const argName = str("name", arg) || str("(restrict//name)[1]", arg) || typeStr;
      lines.push(`- \`${argName}\`${typeStr ? `: \`${typeStr}\`` : ""}`);
    }
  }

  // Return type
  const retRestrictNode = nodes("return/type/restrict", member)[0];
  const retTypeStr = retRestrictNode ? renderReturnType(retRestrictNode) : "";
  const retDesc = str("return/type/description/paragraph[1]", member);
  if (retTypeStr || retDesc) {
    lines.push("");
    if (retTypeStr) lines.push(`**Returns:** \`${retTypeStr}\`${retDesc ? ` — ${retDesc.trim()}` : ""}`);
    else if (retDesc) lines.push(`**Returns:** ${retDesc.trim()}`);
  }

  // Description
  const memberDesc = nodes("description", member)[0];
  if (memberDesc) { lines.push(""); renderDescriptionInto(memberDesc, lines); }

  lines.push("");
}

// ---------------------------------------------------------------------------
// API page renderer  (root element: <type>)
// ---------------------------------------------------------------------------

function renderTypeNode(typeNode) {
  // String enum: <type base="string"><value>"a"</value><value>"b"</value></type>
  const values = strs("value", typeNode);
  if (values.length) return values.join(" | ");
  return str("name", typeNode) || str("@base", typeNode) || "";
}

// Renders a single type descriptor node (either a <type> or a <restrict type="..."> element).
// Style: standard TypeScript-ish syntax (Array<T>, A | B, A & B, [A, B], keyof T, …),
// since types are always emitted inside Markdown backticks.
function renderTypeChild(node) {
  if (node.localName === "type") return renderTypeNode(node);
  const rt = str("@type", node);
  const kids = () => nodes("type | restrict", node).map(c => renderTypeChild(c)).filter(Boolean);
  if (rt === "union") return kids().join(" | ");
  if (rt === "intersection") return kids().join(" & ");
  if (rt === "generic") {
    const parts = kids();
    return parts.length >= 2 ? `${parts[0]}<${parts.slice(1).join(", ")}>` : parts.join("");
  }
  if (rt === "function") {
    const retChildren = nodes("type | restrict", node);
    const retTypeStr = retChildren.length ? renderTypeChild(retChildren[0]) : "void";
    return `() => ${retTypeStr}`;
  }
  if (rt === "keyof" || rt === "typeof") { const k = kids(); return k.length ? `${rt} ${k[0]}` : ""; }
  if (rt === "tuple") return `[${kids().join(", ")}]`;
  if (rt === "rest") { const k = kids(); return k.length ? `...${k[0]}` : ""; }
  if (rt === "infer") { const k = kids(); return k.length ? `infer ${k[0]}` : ""; }
  if (rt === "parenthesized" || rt === "nested") return kids().join(" ");
  if (rt === "conditional") {
    const k = kids();
    return k.length >= 4 ? `${k[0]} extends ${k[1]} ? ${k[2]} : ${k[3]}` : k.join(" ");
  }
  if (rt === "extends") {
    const k = kids();
    return k.length >= 2 ? `${k[0]} extends ${k.slice(1).join(" ")}` : k.join(" ");
  }
  if (rt === "type-predicate") { const k = kids(); return k.length >= 2 ? `${k[0]} is ${k[1]}` : k.join(" "); }
  if (rt === "type-predicate-asserts") { const k = kids(); return k.length >= 2 ? `asserts ${k[0]} is ${k[1]}` : k.join(" "); }
  if (rt === "named") {
    // named wraps a (name, type) pair — e.g. an object property: bindTo: string
    const nm = str("type/name[1]", node);
    const k = kids();
    return nm && k.length >= 2 ? `${nm}: ${k.slice(1).join(" ")}` : k.join(" ");
  }
  if (rt === "type-parameter") return str("type/name[1]", node) || kids().join(" ");
  if (rt === "template-literal") {
    const parts = nodes("type | restrict", node).map(c => str(".", c).replace(/^"|"$/g, "")).join("");
    return parts ? `\`${parts}\`` : "";
  }
  if (rt === "mapped-type") { const k = kids(); return k.length ? `{ ${k.join(" ")} }` : ""; }
  // class, constructor, enum, implements, and anything else: the named child, else all children
  return str(".//name[1]", node) || kids().join(" ");
}

function renderTypeFromRestrict(restrictNode) {
  const inner = nodes("restrict | type", restrictNode)[0];
  if (!inner) return "";
  return renderTypeChild(inner);
}

// <related-links> at the document root — a curated list of follow-up links.
// Internal /latest/ references become fetchable slugs (get_fonto_page can
// retrieve them); external URLs render as plain Markdown links.
function collectRelatedLinks(root) {
  const internal = new Set();
  const external = [];
  for (const link of nodes("related-links//link", root)) {
    const href = str("@reference", link).trim();
    if (!href) continue;
    if (/^https?:\/\//.test(href) || href.startsWith("mailto:")) {
      external.push(`- [${str(".", link).trim() || href}](${href})`);
    } else if (href.startsWith("/latest/")) {
      internal.add(href.split("#")[0]);
    }
  }
  return { internal: [...internal], external };
}

// A return type marked <restrict optional="true"> may be absent (XPath functions: zero-or-one, `T?`).
function renderReturnType(restrictNode) {
  const typeStr = renderTypeFromRestrict(restrictNode);
  if (!typeStr || str("@optional", restrictNode) !== "true") return typeStr;
  return /[|]|=>/.test(typeStr) ? `(${typeStr})?` : `${typeStr}?`;
}

// Renders a list of <arguments><type>…</type></arguments> entries (function
// parameters, component props, operation data) under the given heading.
function renderArgumentList(args, lines, heading) {
  if (!args.length) return;
  lines.push(heading);
  lines.push("");
  for (const arg of args) {
    // Some argument <type>s carry no direct <name>; it lives on the referenced type inside <restrict>
    const argName = str("name", arg) || str("(restrict//name)[1]", arg);
    if (!argName) {
      // Nameless argument carrying an inline object shape (e.g. component props): render without a heading
      if (nodes("members/type", arg).length) {
        lines.push(`**Type:** \`${renderInlineObjectType(arg)}\``);
        lines.push("");
        const argDesc = nodes("description", arg)[0];
        if (argDesc) renderDescriptionInto(argDesc, lines);
        continue;
      }
      warnSkippedElement(arg, "arguments"); continue;
    }
    const isOptional = str("restrict/@optional", arg) === "true";
    lines.push(`### \`${argName}\``);
    lines.push(isOptional ? "*Optional*" : "*Required*");
    lines.push("");
    const restrictNode = nodes("restrict", arg)[0];
    if (restrictNode) {
      const typeStr = renderTypeFromRestrict(restrictNode);
      if (typeStr) { lines.push(`**Type:** \`${typeStr}\``); lines.push(""); }
    }
    const argDesc = nodes("description", arg)[0];
    if (argDesc) renderDescriptionInto(argDesc, lines);
  }
}

function renderApiPage(root, slug) {
  const lines = [];
  lines.push(`# ${slug}`);
  lines.push(`Source: ${BASE}/latest/${slug}`);
  lines.push("");

  warnUnhandledChildren(root, new Set(["name", "source", "restrict", "description", "deprecated", "summary", "overloads", "type-parameters", "arguments", "return", "members", "static-members", "example", "codeblock", "inbound-references", "related-links"]), "root");

  const name = str("name", root);
  if (name) { lines.push(`## ${name}`); lines.push(""); }

  const source = str("source", root);
  if (source) { lines.push(`*Source file: \`${source.trim()}\`*`); lines.push(""); }

  const rootDesc = nodes("description", root)[0];
  if (rootDesc) renderDescriptionInto(rootDesc, lines);

  // Deprecation notice, rendered as a blockquote like a note
  const deprecated = nodes("deprecated", root)[0];
  if (deprecated) {
    const paras = nodes("paragraph", deprecated);
    const texts = (paras.length ? paras.map(p => renderInline(p)) : [renderInline(deprecated)]).filter(Boolean);
    if (texts.length) {
      lines.push("> **Deprecated**");
      for (const t of texts) lines.push(`> ${t}`);
      lines.push("");
    }
  }

  // One-line summary, rendered as a blockquote (like a DITA shortdesc)
  const summary = nodes("summary", root)[0];
  if (summary) {
    const paras = nodes("paragraph", summary);
    const texts = (paras.length ? paras.map(p => renderInline(p)) : [renderInline(summary)]).filter(Boolean);
    for (const t of texts) lines.push(`> ${t}`);
    if (texts.length) lines.push("");
  }

  // Overloaded function/hook: description + parameters from first overload, return type variants listed
  const overloads = nodes("overloads/type", root);
  if (overloads.length) {
    for (const overload of overloads) {
      const desc = nodes("description", overload)[0];
      if (desc) { renderDescriptionInto(desc, lines); break; }
    }

    const firstArgs = nodes("arguments/type", overloads[0]);
    if (firstArgs.length) {
      lines.push("## Parameters");
      lines.push("");
      for (const arg of firstArgs) {
        const argName = str("name", arg) || str("(restrict//name)[1]", arg);
        if (!argName) { warnSkippedElement(arg, "arguments"); continue; }
        const isOptional = str("restrict/@optional", arg) === "true";
        lines.push(`### \`${argName}\``);
        if (isOptional) lines.push("*Optional*");
        lines.push("");
        const restrictNode = nodes("restrict", arg)[0];
        if (restrictNode) {
          const typeStr = renderTypeFromRestrict(restrictNode);
          if (typeStr) { lines.push(`**Type:** \`${typeStr}\``); lines.push(""); }
        }
        const argDesc = nodes("description", arg)[0];
        if (argDesc) renderDescriptionInto(argDesc, lines);
      }
    }

    const retEntries = [];
    for (const overload of overloads) {
      const retRestrictNode = nodes("return/type/restrict", overload)[0];
      const retDescNode = nodes("return/type/description", overload)[0];
      const typeStr = retRestrictNode ? renderReturnType(retRestrictNode) : "";
      const descStr = retDescNode ? str("paragraph[1]", retDescNode).trim() : "";
      if (typeStr) retEntries.push({ typeStr, descStr });
    }
    if (retEntries.length === 1) {
      lines.push(`**Returns:** \`${retEntries[0].typeStr}\`${retEntries[0].descStr ? ` — ${retEntries[0].descStr}` : ""}`);
      lines.push("");
    } else if (retEntries.length > 1) {
      lines.push("## Overloads");
      lines.push("");
      for (const { typeStr, descStr } of retEntries) {
        lines.push(`- Returns \`${typeStr}\`${descStr ? ` — ${descStr}` : ""}`);
      }
      lines.push("");
    }
  }

  // Generic type parameters (<type-parameters><type>… same entry shape as <arguments>)
  renderArgumentList(nodes("type-parameters/type", root), lines, "## Type parameters");

  // Component props (root-level <arguments>); XPath functions call these parameters
  const isXPathFunction = /custom-xpath-functions/.test(source);
  renderArgumentList(nodes("arguments/type", root), lines, isXPathFunction ? "## Parameters" : "## Component props");

  // Root-level return type (non-overloaded functions, e.g. XPath functions)
  const rootRetRestrictNode = nodes("return/type/restrict", root)[0];
  const rootRetTypeStr = rootRetRestrictNode ? renderReturnType(rootRetRestrictNode) : "";
  const rootRetDesc = str("return/type/description/paragraph[1]", root).trim();
  if (rootRetTypeStr) {
    lines.push(`**Returns:** \`${rootRetTypeStr}\`${rootRetDesc ? ` — ${rootRetDesc}` : ""}`);
    lines.push("");
  } else if (rootRetDesc) {
    lines.push(`**Returns:** ${rootRetDesc}`);
    lines.push("");
  }

  for (const member of nodes("members/type", root)) renderMember(member, lines);

  // Static members (e.g. Children.toArray) render like instance members, under their own heading
  const staticMembers = nodes("static-members/type", root);
  if (staticMembers.length) {
    lines.push("## Static members"); lines.push("");
    for (const member of staticMembers) renderMember(member, lines);
  }

  // Code examples — <example> may wrap a <code-block language="…"> plus prose
  // (headings, paragraphs, lists); the fence gets the code's language tag.
  const examples = nodes("//example", root);
  const looseBlocks = nodes("//code-block[not(ancestor::example)] | //codeblock[not(ancestor::example)]", root);
  if (examples.length || looseBlocks.length) {
    lines.push("## Examples"); lines.push("");
    for (const ex of examples) {
      renderDescriptionInto(ex, lines, "example"); // prose children; codeblocks are skipped there
      for (const cb of nodes("code-block | codeblock", ex)) {
        lines.push("```" + codeLanguage(cb)); lines.push(str(".", cb).trim()); lines.push("```"); lines.push("");
      }
    }
    for (const cb of looseBlocks) {
      lines.push("```" + codeLanguage(cb)); lines.push(str(".", cb).trim()); lines.push("```"); lines.push("");
    }
  }

  // Related links
  const seen = new Set();
  for (const href of strs("//@reference[starts-with(., '/latest/')]", root)) {
    const base = href.split("#")[0];
    // Fragment anchors on this page are opaque UUIDs pointing to members already rendered above
    if (base.endsWith(slug) || seen.has(base)) continue;
    if (!seen.size) lines.push("## Related pages");
    seen.add(base);
    lines.push(`- ${base.replace(/^\/latest\//, "")}`);
  }
  if (seen.size) lines.push("");

  // External links from <related-links> (internal ones are already listed above)
  const relatedExternal = collectRelatedLinks(root).external;
  if (relatedExternal.length) {
    lines.push("## External links"); lines.push("");
    for (const l of relatedExternal) lines.push(l);
    lines.push("");
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Operation page renderer  (root element: <operation> | <operation-step>)
//
// Operation pages are neither <type> nor DITA: they carry a <summary>, a
// <description>, optional <user-facing> UI metadata, typed <arguments>
// (operation data), the <steps> pipeline, and <inbound-references>.
// ---------------------------------------------------------------------------

function renderOperationPage(root, slug) {
  const lines = [];
  lines.push(`# ${slug}`);
  lines.push(`Source: ${BASE}/latest/${slug}`);
  lines.push("");

  warnUnhandledChildren(root, new Set(["name", "source", "summary", "description", "user-facing", "arguments", "return", "returns", "alternatives", "steps", "state-steps", "codeblock", "code-block", "inbound-references", "related-links"]), "root");

  const name = str("name", root);
  if (name) { lines.push(`## ${name}`); lines.push(""); }

  const stepType = str("@type", root);
  if (stepType) { lines.push(`*Step type: ${stepType}*`); lines.push(""); }

  const source = str("source", root);
  if (source) { lines.push(`*Source file: \`${source.trim()}\`*`); lines.push(""); }

  const summary = nodes("summary", root)[0];
  if (summary) {
    const paras = nodes("paragraph", summary);
    const texts = (paras.length ? paras.map(p => renderInline(p)) : [renderInline(summary)]).filter(Boolean);
    for (const t of texts) lines.push(`> ${t}`);
    if (texts.length) lines.push("");
  }

  const description = nodes("description", root)[0];
  if (description) renderDescriptionInto(description, lines);

  const userFacing = nodes("user-facing", root)[0];
  if (userFacing) {
    const label = str("label", userFacing).trim();
    const desc = str("description", userFacing).trim();
    const icon = str("icon", userFacing).trim();
    if (label || desc || icon) {
      lines.push("## User-facing");
      lines.push("");
      if (label) lines.push(`- **Label:** ${label}`);
      if (desc) lines.push(`- **Description:** ${desc}`);
      if (icon) lines.push(`- **Icon:** \`${icon}\``);
      lines.push("");
    }
  }

  renderArgumentList(nodes("arguments/type", root), lines, "## Parameters");

  // Root-level return type (<operation-step> transforms return step data)
  const rootRetRestrictNode = nodes("return/type/restrict", root)[0];
  const rootRetTypeStr = rootRetRestrictNode ? renderReturnType(rootRetRestrictNode) : "";
  const rootRetDesc = str("return/type/description/paragraph[1]", root).trim();
  if (rootRetTypeStr) {
    lines.push(`**Returns:** \`${rootRetTypeStr}\`${rootRetDesc ? ` — ${rootRetDesc}` : ""}`);
    lines.push("");
  } else if (rootRetDesc) {
    lines.push(`**Returns:** ${rootRetDesc}`);
    lines.push("");
  }

  // <returns> (plural variant): returned operation data, same shape as <arguments> entries
  const returns = nodes("returns/type", root);
  if (returns.length) {
    lines.push("## Returns"); lines.push("");
    for (const ret of returns) {
      const retName = str("name", ret);
      const restrictNode = nodes("restrict", ret)[0];
      const typeStr = restrictNode ? renderTypeFromRestrict(restrictNode) : "";
      const desc = str("description/paragraph[1]", ret).trim();
      if (retName) lines.push(`- \`${retName}\`${typeStr ? ` (\`${typeStr}\`)` : ""}${desc ? ` — ${desc}` : ""}`);
    }
    lines.push("");
  }

  // <alternatives>: this operation groups the following alternative operations
  const altNames = strs("alternatives/operation/name", root).map(s => s.trim()).filter(Boolean);
  if (altNames.length) {
    lines.push("## Alternatives");
    lines.push("");
    lines.push("This operation groups the following alternative operations:");
    lines.push("");
    for (const a of altNames) lines.push(`- \`${a}\``);
    lines.push("");
  }

  const steps = nodes("steps/step", root);
  if (steps.length) {
    lines.push("## Steps");
    lines.push("");
    for (const step of steps) {
      const t = str(".", step).trim();
      if (t) lines.push(`- \`${t}\``);
    }
    lines.push("");
  }

  // <state-steps>: the transforms/steps that compute the operation's state
  const stateSteps = nodes("state-steps/step", root);
  if (stateSteps.length) {
    lines.push("## State steps");
    lines.push("");
    for (const step of stateSteps) {
      const t = str(".", step).trim();
      if (t) lines.push(`- \`${t}\``);
    }
    lines.push("");
  }

  const codeBlocks = nodes("//code-block | //codeblock", root);
  if (codeBlocks.length) {
    lines.push("## Examples"); lines.push("");
    for (const cb of codeBlocks) {
      lines.push("```" + codeLanguage(cb)); lines.push(str(".", cb).trim()); lines.push("```"); lines.push("");
    }
  }

  const seen = new Set();
  for (const href of strs("//@reference[starts-with(., '/latest/')]", root)) {
    const base = href.split("#")[0];
    if (base.endsWith(slug) || seen.has(base)) continue;
    if (!seen.size) lines.push("## Related pages");
    seen.add(base);
    lines.push(`- ${base.replace(/^\/latest\//, "")}`);
  }
  if (seen.size) lines.push("");

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// DITA nested topics
//
// Fonto's DITA source nests <topic> elements as siblings of <body> (a
// "compound topic" — e.g. one REST contract page with one nested <topic> per
// endpoint, each further nested into Parameters/Responses/Examples). Content
// only ever lives in the root topic's own <body>, so without this, anything
// under a nested <topic> — which for endpoint/contract pages is most of the
// page — is silently dropped.
// ---------------------------------------------------------------------------

const BODY_ELEMENTS = "local-name()='body' or local-name()='taskbody' or local-name()='refbody' or local-name()='conbody'";
const BODY_LOCAL_NAMES = new Set(["body", "taskbody", "refbody", "conbody"]);

// DITA task metadata blocks inside <taskbody>: prereq/context come before the
// steps, result/postreq after them. Rendered in place with a bold label.
const TASK_BLOCK_LABELS = {
  prereq: "Prerequisites",
  context: "Context",
  result: "Result",
  postreq: "Postrequisites",
};
const TASK_BLOCK_ELEMENTS = "prereq | context | result | postreq";

function renderTaskBlock(node, lines) {
  lines.push(`**${TASK_BLOCK_LABELS[node.localName]}**`);
  lines.push("");
  renderBodyContent(node, lines);
}

function absUrl(href) {
  if (href.startsWith("//")) return "https:" + href;
  if (href.startsWith("/")) return BASE + href;
  return href;
}

function renderList(list, lines) {
  const marker = list.localName === "ol" ? "1." : "-";
  for (const li of nodes("li", list)) {
    const paras = nodes("p", li);
    const t = paras.length ? paras.map(p => renderInline(p)).join(" ") : renderInline(li);
    if (t) lines.push(`${marker} ${t}`);
  }
  lines.push("");
}

function renderBodyContent(body, lines, skipTitledFigs = false) {
  for (const child of nodes("*", body)) {
    const ln = child.localName;
    if (ln === "note") {
      renderNote(child, lines);
    } else if (ln === "p") {
      const t = renderInline(child);
      if (t) { lines.push(t); lines.push(""); }
    } else if (ln === "simpletable") {
      renderSimpletable(child, lines);
    } else if (ln === "table") {
      renderCalsTable(child, lines);
    } else if (ln === "fig") {
      const codeblocks = nodes("codeblock", child);
      const figTitle = str("title", child);
      if (codeblocks.length) {
        if (figTitle) { lines.push(`**${figTitle.trim()}**`); lines.push(""); }
        for (const cb of codeblocks) { lines.push("```" + codeLanguage(cb)); lines.push(str(".", cb).trim()); lines.push("```"); lines.push(""); }
      } else if (figTitle && !skipTitledFigs) {
        // At the root body, titled figs are nav panels rendered under Topics
        const figDesc = str("desc/p | shortdesc", child);
        const href = str("data/@href", child);
        lines.push(href ? `**[${figTitle.trim()}](${BASE}${href})**` : `**${figTitle.trim()}**`);
        if (figDesc) lines.push(figDesc.trim());
        lines.push("");
      } else if (!figTitle) {
        const media = str("object/@data", child) || str("data/@href", child);
        if (media) { lines.push(`- [Embedded media](${absUrl(media.trim())})`); lines.push(""); }
      }
    } else if (ln === "object") {
      const media = str("@data", child).trim();
      if (media) { lines.push(`- [Embedded media](${absUrl(media)})`); lines.push(""); }
    } else if (ln === "codeblock") {
      lines.push("```" + codeLanguage(child)); lines.push(str(".", child).trim()); lines.push("```"); lines.push("");
    } else if (ln === "steps") {
      for (const step of nodes("step", child)) {
        const cmd = renderInline(nodes("cmd", step)[0] || step);
        if (cmd) lines.push(`1. ${cmd}`);
        for (const p of nodes("info/p", step)) { const t = renderInline(p); if (t) lines.push(`   ${t}`); }
      }
      lines.push("");
    } else if (ln === "ol" || ln === "ul") {
      renderList(child, lines);
    } else if (ln === "div") {
      renderBodyContent(child, lines, skipTitledFigs);
    } else if (ln === "section") {
      const sTitle = str("title", child);
      if (sTitle) { lines.push(`**${sTitle.trim()}**`); lines.push(""); }
      renderBodyContent(child, lines, skipTitledFigs);
    } else if (TASK_BLOCK_LABELS[ln]) {
      renderTaskBlock(child, lines);
    } else {
      // Other element types (untitled/image-only figs, dl, raw comments, ...) are skipped.
      warnSkippedElement(child, "body");
    }
  }
}

function renderNestedTopics(root, lines, depth) {
  for (const topic of nodes("topic", root)) {
    const title = str("title", topic);
    if (title) { lines.push(`${"#".repeat(Math.min(depth + 1, 6))} ${title.trim()}`); lines.push(""); }
    const shortdesc = str("shortdesc", topic);
    if (shortdesc) { lines.push(`> ${shortdesc.trim()}`); lines.push(""); }
    const body = nodes(`*[${BODY_ELEMENTS}]`, topic)[0];
    if (body) renderBodyContent(body, lines);
    renderNestedTopics(topic, lines, depth + 1);
  }
}

// ---------------------------------------------------------------------------
// DITA page renderer  (root element: topic | task | concept | reference)
// ---------------------------------------------------------------------------

function renderDitaPage(root, slug) {
  const lines = [];

  const title = str("title", root);
  lines.push(`# ${title || slug}`);
  lines.push(`Source: ${BASE}/latest/${slug}`);
  lines.push("");

  // Root-level elements this renderer does not handle — e.g. everything on an
  // <operation> page (name, summary, arguments, steps) — would be silently
  // dropped, so warn for each that carries content.
  warnUnhandledChildren(root, new Set(["title", "shortdesc", "prolog", "inbound-references", "related-links", "faqlist", "topic", ...BODY_LOCAL_NAMES]), "root");

  const shortdesc = str("shortdesc", root);
  if (shortdesc) { lines.push(`> ${shortdesc.trim()}`); lines.push(""); }

  // body / taskbody / refbody / conbody — handle all DITA body types
  const body = nodes(`*[${BODY_ELEMENTS}]`, root)[0];
  if (body) {
    warnUnhandledChildren(body, new Set(["note", "section", "steps", "p", "simpletable", "table", "fig", "codeblock", "ol", "ul", "div", "object", "prereq", "context", "result", "postreq"]), "body");

    // Top-level notes (e.g. a callout directly under <body>, before any section)
    for (const note of nodes("note", body)) renderNote(note, lines);

    // Sections with titles
    for (const section of nodes("*[local-name()='section']", body)) {
      warnUnhandledChildren(section, new Set(["title", "p", "steps", "ol", "ul", "simpletable", "table", "fig", "codeblock", "div", "object", "prereq", "context", "result", "postreq"]), "section");
      const sTitle = str("title", section);
      if (sTitle) { lines.push(`### ${sTitle.trim()}`); lines.push(""); }
      for (const p of nodes("p", section)) { const t = renderInline(p); if (t) { lines.push(t); lines.push(""); } }
      // steps
      for (const step of nodes("steps/step | ol/li", section)) {
        const cmdNode = nodes("cmd", step)[0] || step;
        const cmd = renderInline(cmdNode);
        if (cmd) lines.push(`1. ${cmd}`);
      }
      for (const table of nodes("simpletable", section)) renderSimpletable(table, lines);
      for (const table of nodes("table", section)) renderCalsTable(table, lines);
      for (const list of nodes("ul", section)) renderList(list, lines);
      for (const el of nodes(TASK_BLOCK_ELEMENTS, section)) renderTaskBlock(el, lines);
    }

    // Steps at body level (task pages)
    const steps = nodes("steps/step", body);
    if (steps.length) {
      lines.push("### Steps"); lines.push("");
      for (const step of steps) {
        const cmd = renderInline(nodes("cmd", step)[0] || step);
        if (cmd) lines.push(`1. ${cmd}`);
        for (const p of nodes("info/p", step)) { const t = renderInline(p); if (t) lines.push(`   ${t}`); }
      }
      lines.push("");
    }

    // Task metadata blocks (prereq/context/result/postreq), in document order
    for (const el of nodes(TASK_BLOCK_ELEMENTS, body)) renderTaskBlock(el, lines);

    // Top-level paragraphs
    for (const p of nodes("p", body)) { const t = renderInline(p); if (t) { lines.push(t); lines.push(""); } }

    // Top-level simpletables and CALS tables
    for (const table of nodes("simpletable", body)) renderSimpletable(table, lines);
    for (const table of nodes("table", body)) renderCalsTable(table, lines);

    // Top-level lists
    for (const list of nodes("ol | ul", body)) renderList(list, lines);

    // div containers (e.g. nav panels): their titled figs render under Topics below
    for (const div of nodes("div", body)) renderBodyContent(div, lines, true);
    // Media embeds: untitled figs wrapping <object>, or bare <object> elements
    for (const media of nodes("fig[not(title)]/object/@data | object/@data", body)) {
      const href = (media.value || "").trim();
      if (href) { lines.push(`- [Embedded media](${absUrl(href)})`); lines.push(""); }
    }

    // Nav panels (div > fig with title + shortdesc)
    const figs = nodes(".//fig[title]", body);
    if (figs.length) {
      lines.push("### Topics"); lines.push("");
      for (const fig of figs) {
        const figTitle = str("title", fig);
        const figDesc = str("desc/p | shortdesc", fig);
        const href = str("data/@href", fig);
        if (figTitle) {
          lines.push(href ? `**[${figTitle.trim()}](${BASE}${href})**` : `**${figTitle.trim()}**`);
          if (figDesc) lines.push(figDesc.trim());
          lines.push("");
        }
      }
    }
  }

  // FAQ list at the root: <faqlist><title/><faqlistbody><faq><question/><answer/>…
  for (const faqlist of nodes("faqlist", root)) {
    const fTitle = str("title", faqlist).trim();
    lines.push(`## ${fTitle || "Frequently asked questions"}`);
    lines.push("");
    for (const faq of nodes("faqlistbody/faq", faqlist)) {
      const q = nodes("question", faq)[0];
      const qt = q ? renderInline(q) : "";
      if (qt) { lines.push(`**${qt}**`); lines.push(""); }
      const a = nodes("answer", faq)[0];
      if (a) renderBodyContent(a, lines);
    }
  }

  // Nested topics (compound-topic DITA pattern — e.g. one section per REST
  // endpoint on a contract page). Each renders its own codeblocks in place.
  renderNestedTopics(root, lines, 1);

  // Code examples that live directly under the root topic's own body.
  // (Codeblocks inside nested topics were already rendered above, in place.)
  const codeBlocks = body ? nodes(".//codeblock", body) : [];
  if (codeBlocks.length) {
    lines.push("## Examples"); lines.push("");
    for (const cb of codeBlocks) {
      lines.push("```" + codeLanguage(cb)); lines.push(str(".", cb).trim()); lines.push("```"); lines.push("");
    }
  }

  // <related-links> at the root: internal pages as fetchable slugs, external as links
  const { internal, external } = collectRelatedLinks(root);
  if (internal.length) {
    lines.push("## Related pages"); lines.push("");
    for (const base of internal) lines.push(`- ${base.replace(/^\/latest\//, "")}`);
    lines.push("");
  }
  if (external.length) {
    lines.push("## External links"); lines.push("");
    for (const l of external) lines.push(l);
    lines.push("");
  }

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

export function xmlToMarkdown(xml, slug) {
  const doc = parseXmlDocument(xml);
  const root = doc.documentElement;
  renderContext = { slug, rootElement: root.localName };
  try {
    const markdown = root.localName === "type"
      ? renderApiPage(root, slug)
      : root.localName === "operation" || root.localName === "operation-step"
        ? renderOperationPage(root, slug)
        : renderDitaPage(root, slug);
    warnIfEmptyRender(markdown);
    return markdown;
  } finally {
    renderContext = null;
  }
}

// ---------------------------------------------------------------------------
// Page catalog (from search index)
// ---------------------------------------------------------------------------

let catalogCache = null;

async function buildCatalog() {
  const res = await fetch(`${BASE}/api/search/latest?q=&all=true`, { headers: HEADERS });
  if (!res.ok) throw new Error(`Failed to fetch catalog: ${res.status}`);
  const data = await res.json();
  return (data.results || [])
    .filter(r => r.pagePath)
    .map(r => ({
      slug: r.pagePath,
      title: r.navtitle || r.title,
      url: `${BASE}/latest/${r.pagePath}`,
      product: r.product,
      ancestry: r.ancestry || [],
    }));
}

export async function getCatalog() {
  if (!catalogCache) catalogCache = await buildCatalog();
  return catalogCache;
}

export async function listPages(keyword) {
  const catalog = await getCatalog();
  const q = keyword.toLowerCase();
  return catalog.filter(p =>
    p.title.toLowerCase().includes(q) ||
    p.slug.toLowerCase().includes(q) ||
    p.product?.toLowerCase().includes(q) ||
    p.ancestry.some(a => a.toLowerCase().includes(q))
  );
}

// ---------------------------------------------------------------------------
// API symbol lookup (exact name → page)
// ---------------------------------------------------------------------------

// Reduces what an agent might paste — `createIconWidget()`,
// `fontoxml-families/src/createIconWidget.ts`, `documentsManager.getNodeById`
// — to the bare symbol name used as the API page title.
export function normalizeApiName(name) {
  let n = name.trim().replace(/\(.*\)$/, "");
  n = n.split("/").pop().replace(/\.(ts|tsx|js|jsx)$/, "");
  return n.trim();
}

const isApiPage = p => p.ancestry.includes("API");

// Finds catalog pages whose title matches `name` exactly. Case-sensitive
// matches rank first (Fonto has e.g. both the `DocumentsManager` class and the
// `documentsManager` manager instance), then API pages before guides. A
// dotted name like `documentsManager.getNodeById` falls back to its owner.
export function findApiMatches(catalog, name) {
  const target = normalizeApiName(name);
  if (!target) return [];
  const lower = target.toLowerCase();
  const rank = p => (p.title === target ? 0 : 2) + (isApiPage(p) ? 0 : 1);
  const matches = catalog
    .filter(p => p.title.toLowerCase() === lower)
    .sort((a, b) => rank(a) - rank(b));
  if (matches.length === 0 && target.includes(".")) {
    return findApiMatches(catalog, target.slice(0, target.lastIndexOf(".")));
  }
  return matches;
}

// Resolves an API name to its documentation page in one call. Returns the
// best match's content plus any other same-named pages; when nothing matches
// by name, returns full-text search results as suggestions instead.
export async function lookupApi(name) {
  const matches = findApiMatches(await getCatalog(), name);
  if (matches.length === 0) {
    const suggestions = (await searchDocs(normalizeApiName(name) || name)).slice(0, 5);
    return { found: false, alternatives: [], suggestions };
  }
  const [match, ...alternatives] = matches;
  return { found: true, match, content: await fetchPage(match.slug), alternatives, suggestions: [] };
}

// ---------------------------------------------------------------------------
// Search via Fonto search API
// ---------------------------------------------------------------------------

const SEARCH_API = `${BASE}/api/search/latest`;

export async function searchDocs(query) {
  const url = `${SEARCH_API}?q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: HEADERS });
  if (!res.ok) throw new Error(`Search failed: ${res.status}`);
  const data = await res.json();
  return (data.results || []).slice(0, 20).map(r => ({
    title: r.title,
    slug: r.pagePath,
    url: `${BASE}/latest/${r.pagePath}`,
    description: r.snippet || "",
  }));
}

// ---------------------------------------------------------------------------
// Fetch a page  (10-minute in-process cache to absorb same-session refetches)
// ---------------------------------------------------------------------------

const PAGE_CACHE_TTL = 10 * 60 * 1000;
const pageCache = new Map(); // slug -> { markdown, expiresAt }

export async function fetchPage(slug) {
  const clean = slug.replace(/^\/?(latest\/)?/, "");
  const cached = pageCache.get(clean);
  if (cached && cached.expiresAt > Date.now()) return cached.markdown;

  const xmlUrl = `${BASE}/static/xml/latest/${clean}.xml`;
  const res = await fetch(xmlUrl, { headers: HEADERS });
  if (!res.ok) throw new Error(`Could not fetch "${slug}" (HTTP ${res.status}). Try searching first to find the correct slug.`);
  const markdown = xmlToMarkdown(await res.text(), slug);

  if (pageCache.size >= 200) {
    const now = Date.now();
    for (const [k, v] of pageCache) if (v.expiresAt <= now) pageCache.delete(k);
  }
  pageCache.set(clean, { markdown, expiresAt: Date.now() + PAGE_CACHE_TTL });
  return markdown;
}
