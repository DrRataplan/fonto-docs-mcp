import { test } from "node:test";
import assert from "node:assert/strict";
import { xmlToMarkdown, normalizeApiName, findApiMatches } from "./fonto.js";
import { handleMcpRequest, formatLookupResult, MCP_TOOLS, MCP_RESOURCES, MCP_RESOURCE_TEMPLATES } from "./mcp.js";

const BASE = "https://documentation.fontoxml.com";

// ---------------------------------------------------------------------------
// API page tests  (<type> root)
// ---------------------------------------------------------------------------

test("API page: title and source line", () => {
  const xml = `<type><name>MyApi</name></type>`;
  const md = xmlToMarkdown(xml, "api/my-api");
  assert.match(md, /^# api\/my-api/);
  assert.match(md, /Source: https:\/\/documentation\.fontoxml\.com\/latest\/api\/my-api/);
  assert.match(md, /## MyApi/);
});

test("API page: description with paragraph and list", () => {
  const xml = `<type>
    <name>MyApi</name>
    <description>
      <paragraph>First paragraph text.</paragraph>
      <list>
        <list-item><paragraph>Item one</paragraph></list-item>
        <list-item><paragraph>Item two</paragraph></list-item>
      </list>
    </description>
  </type>`;
  const md = xmlToMarkdown(xml, "api/my-api");
  assert.match(md, /First paragraph text\./);
  assert.match(md, /- Item one/);
  assert.match(md, /- Item two/);
});

test("API page: member with parameters and return type", () => {
  const xml = `<type>
    <name>MyApi</name>
    <members>
      <type>
        <name>doSomething</name>
        <arguments>
          <type><name>options</name><restrict><type base="Object"/></restrict></type>
          <type><name>callback</name><restrict><type base="Function"/></restrict></type>
        </arguments>
        <return>
          <type><restrict><type base="Promise"/></restrict></type>
        </return>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "api/my-api");
  assert.match(md, /### `doSomething`/);
  assert.match(md, /\*\*Parameters:\*\*/);
  assert.match(md, /- `options`: `Object`/);
  assert.match(md, /- `callback`: `Function`/);
  assert.match(md, /\*\*Returns:\*\* `Promise`/);
});

test("API page: member with restrict base type label", () => {
  const xml = `<type>
    <name>Notifier</name>
    <members>
      <type>
        <name>subscribe</name>
        <restrict><type base="method"/></restrict>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "api/notifier");
  assert.match(md, /\*method\*/);
});

test("API page: code examples section", () => {
  const xml = `<type>
    <name>MyApi</name>
    <members>
      <type>
        <name>create</name>
        <description><codeblock>const x = create();</codeblock></description>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "api/my-api");
  assert.match(md, /## Examples/);
  assert.match(md, /```\nconst x = create\(\);\n```/);
});

test("API page: <example> renders as a fenced code block with its language tag and logs no skip warning", () => {
  const xml = `<type>
    <name>xpathTest</name>
    <example><code-block language="xpath">self::p</code-block></example>
    <example><code-block language="xquery">self::x:p and parent::x:div</code-block></example>
  </type>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "api/xpathtest"); });
  assert.match(md, /## Examples/);
  assert.match(md, /```xpath\nself::p\n```/);
  assert.match(md, /```xquery\nself::x:p and parent::x:div\n```/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("code fence language: xml:lang x-code- prefix is stripped, 'other' renders as a plain fence", () => {
  const xml = `<type>
    <name>MyApi</name>
    <example><codeblock xml:lang="x-code-ts">const x: number = 1;</codeblock></example>
    <example><codeblock xml:lang="x-code-other">unspecified snippet</codeblock></example>
  </type>`;
  const md = xmlToMarkdown(xml, "api/my-api");
  assert.match(md, /```ts\nconst x: number = 1;\n```/);
  assert.match(md, /```\nunspecified snippet\n```/);
});

test("API page: prose inside an <example> renders alongside the code fence", () => {
  const xml = `<type>
    <name>MyApi</name>
    <example>
      <code-block language="javascript">doThing();</code-block>
      <heading level="1">Applies to:</heading>
      <list><list-item><paragraph>All families</paragraph></list-item></list>
      <paragraph>Prose inside an example.</paragraph>
    </example>
  </type>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "api/my-api"); });
  assert.match(md, /## Examples\n\n\*\*Applies to:\*\*\n\n- All families\n\nProse inside an example\.\n\n```javascript\ndoThing\(\);\n```/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("API page: <summary> renders as a blockquote and <type-parameters> as a section, without skip warnings", () => {
  const xml = `<type>
    <name>BrowseResponseItem</name>
    <summary><paragraph>The browse item returned in a standard browse response.</paragraph></summary>
    <type-parameters>
      <type>
        <name>Mutability</name>
        <restrict><type reference="/latest/fontonodemutability-e20c7cc15d2"><name>FontoNodeMutability</name></type></restrict>
      </type>
    </type-parameters>
  </type>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "api/browse-response-item"); });
  assert.match(md, /> The browse item returned in a standard browse response\./);
  assert.match(md, /## Type parameters\n\n### `Mutability`\n\*Required\*\n\n\*\*Type:\*\* `FontoNodeMutability`/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("API page: <static-members> render under their own heading", () => {
  const xml = `<type>
    <name>Children</name>
    <members><type><name>map</name><restrict><type base="function"/></restrict></type></members>
    <static-members>
      <type sdk="true"><name>toArray</name><restrict><type base="function"/></restrict><description><paragraph>Convert children to a plain array.</paragraph></description></type>
    </static-members>
  </type>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "api/children"); });
  assert.match(md, /### `map`/);
  assert.match(md, /## Static members\n\n### `toArray`\n\*function\*\n\nConvert children to a plain array\./);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("API page: nameless argument with inline object members renders as an object type", () => {
  const xml = `<type>
    <name>ForeignComponents</name>
    <arguments>
      <type>
        <restrict><type base="intersection"/></restrict>
        <members>
          <type><name>children</name><restrict optional="true"><type reference="/latest/reactnode-1"><name>ReactNode</name></type></restrict></type>
          <type><name>onRef</name><restrict><type reference="/latest/fdsonrefcallback-2"><name>FdsOnRefCallback</name></type></restrict></type>
        </members>
        <description><paragraph>Props applied to the wrapping div.</paragraph></description>
      </type>
    </arguments>
  </type>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "api/foreigncomponents"); });
  assert.match(md, /## Component props\n\n\*\*Type:\*\* `\{ children: ReactNode; onRef: FdsOnRefCallback \}`\n\nProps applied to the wrapping div\./);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("type rendering: intersection, keyof, tuple, rest, and conditional restricts use TS-style syntax", () => {
  const xml = `<type>
    <name>Demo</name>
    <arguments>
      <type><name>opts</name><restrict><restrict type="intersection"><type reference="/latest/a-1"><name>A</name></type><type reference="/latest/b-2"><name>B</name></type></restrict></restrict></type>
      <type><name>key</name><restrict><restrict type="keyof"><type reference="/latest/c-3"><name>C</name></type></restrict></restrict></type>
      <type><name>pair</name><restrict><restrict type="tuple"><type base="string"/><type base="number"/></restrict></restrict></type>
      <type><name>rest</name><restrict><restrict type="rest"><type base="string"/></restrict></restrict></type>
    </arguments>
  </type>`;
  const md = xmlToMarkdown(xml, "api/demo");
  assert.match(md, /### `opts`\n\*Required\*\n\n\*\*Type:\*\* `A & B`/);
  assert.match(md, /### `key`[\s\S]*?`keyof C`/);
  assert.match(md, /### `pair`[\s\S]*?`\[string, number\]`/);
  assert.match(md, /### `rest`[\s\S]*?`\.\.\.string`/);
});

test("operation page: <state-steps> render as a State steps section without a skip warning", () => {
  const xml = `<operation>
    <name>toggle</name>
    <steps><step unresolved="true">main-step</step></steps>
    <state-steps>
      <step reference="docs/x.xml">setBordersByCellNodeIdToSelectedCells</step>
      <step unresolved="true">cals-toggle-borders-for-selected-cells</step>
    </state-steps>
  </operation>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "op/toggle"); });
  assert.match(md, /## State steps\n\n- `setBordersByCellNodeIdToSelectedCells`\n- `cals-toggle-borders-for-selected-cells`/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("API page: argument whose name lives on the referenced type inside <restrict> still renders", () => {
  const xml = `<type>
    <name>useOperation</name>
    <arguments>
      <type id="id-1">
        <restrict optional="true"><type reference="/latest/useoperationoptions-f8f052b24267"><name>UseOperationOptions</name></type></restrict>
        <description><paragraph>The operationData to pass to the operation.</paragraph></description>
      </type>
    </arguments>
  </type>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "api/useoperation"); });
  assert.match(md, /### `UseOperationOptions`\n\*Optional\*\n\n\*\*Type:\*\* `UseOperationOptions`\n\nThe operationData to pass to the operation\./);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("API page: <deprecated> renders as a blockquote and logs no skip warning", () => {
  const xml = `<type>
    <name>precompileXPath</name>
    <description><paragraph>Compiles an XPath expression.</paragraph></description>
    <deprecated><paragraph>This API is deprecated. <xref format="dita" href="/latest/upgrade-instructions-53f5b02b6e48">See upgrade instructions</xref>.</paragraph></deprecated>
  </type>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "api/precompilexpath"); });
  assert.match(md, /> \*\*Deprecated\*\*\n> This API is deprecated\. \[See upgrade instructions\]\(https:\/\/documentation\.fontoxml\.com\/latest\/upgrade-instructions-53f5b02b6e48\)\./);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("API page: overloaded function renders description, parameters, and return overloads", () => {
  const xml = `<type>
    <name>useXPath</name>
    <overloads>
      <type>
        <description>
          <paragraph>A React hook which runs an XPath expression.</paragraph>
        </description>
        <arguments>
          <type id="id-1">
            <name>expression</name>
            <restrict>
              <restrict type="union">
                <type><name>XPathQuery</name></type>
                <type base="null"/>
              </restrict>
            </restrict>
            <description><paragraph>The XPath expression to evaluate.</paragraph></description>
          </type>
          <type id="id-2">
            <name>options</name>
            <restrict optional="true">
              <type><name>XPathObserverOptions</name></type>
            </restrict>
          </type>
        </arguments>
        <return>
          <type>
            <restrict><type base="string"/></restrict>
          </type>
        </return>
      </type>
      <type>
        <arguments>
          <type id="id-1b"><name>expression</name><restrict><type base="null"/></restrict></type>
        </arguments>
        <return>
          <type>
            <restrict><type base="boolean"/></restrict>
          </type>
        </return>
      </type>
    </overloads>
  </type>`;
  const md = xmlToMarkdown(xml, "usexpath-abc");
  assert.match(md, /A React hook which runs an XPath expression\./);
  assert.match(md, /## Parameters/);
  assert.match(md, /### `expression`/);
  assert.match(md, /\*\*Type:\*\* `XPathQuery \| null`/);
  assert.match(md, /The XPath expression to evaluate\./);
  assert.match(md, /### `options`/);
  assert.match(md, /\*Optional\*/);
  assert.match(md, /## Overloads/);
  assert.match(md, /Returns `string`/);
  assert.match(md, /Returns `boolean`/);
});

test("API page: non-overloaded XPath function renders parameters and root return type", () => {
  const xml = `<type>
    <name>fonto:column-spec</name>
    <source export="default">fontoxml-table-flow/src/custom-xpath-functions/columnSpec.ts</source>
    <restrict><type base="xpath:function"/></restrict>
    <description><paragraph>Returns column specification.</paragraph></description>
    <arguments>
      <type><name>columnSpecifications</name><restrict><type base="node()"/></restrict></type>
      <type><name>columnIdentifier</name><restrict><type base="xs:string"/></restrict></type>
    </arguments>
    <return>
      <type>
        <restrict optional="true"><type base="item()"/></restrict>
        <description><paragraph>The related column specification object</paragraph></description>
      </type>
    </return>
  </type>`;
  const md = xmlToMarkdown(xml, "fonto-column-spec-0d3684963eb6");
  assert.match(md, /## Parameters/);
  assert.doesNotMatch(md, /## Component props/);
  assert.match(md, /### `columnIdentifier`/);
  assert.match(md, /\*\*Returns:\*\* `item\(\)\?` — The related column specification object/);
});

test("API page: root-level return type without description", () => {
  const xml = `<type>
    <name>myFunction</name>
    <arguments>
      <type><name>value</name><restrict><type base="string"/></restrict></type>
    </arguments>
    <return><type><restrict><type base="boolean"/></restrict></type></return>
  </type>`;
  const md = xmlToMarkdown(xml, "api/my-function");
  assert.match(md, /## Component props/);
  assert.match(md, /\*\*Returns:\*\* `boolean`\n/);
});

test("API page: optional return type in overloads is marked with ?", () => {
  // Modelled on fonto:curated-text-in-node, whose overloads share an optional xs:string return
  const xml = `<type>
    <name>fonto:curated-text-in-node</name>
    <source>fontoxml-selection/src/custom-xpath-functions/curatedTextInNode.ts</source>
    <overloads>
      <type>
        <arguments>
          <type><name>$node</name><restrict><type base="node()"/></restrict></type>
        </arguments>
        <return>
          <type>
            <restrict optional="true"><type base="xs:string"/></restrict>
            <description><paragraph>A string containing the curated text.</paragraph></description>
          </type>
        </return>
      </type>
      <type>
        <arguments>
          <type><name>$node</name><restrict><type base="node()"/></restrict></type>
          <type><name>$options</name><restrict><type base="map(*)"/></restrict></type>
        </arguments>
        <return>
          <type>
            <restrict><type base="xs:integer"/></restrict>
            <description><paragraph>A count.</paragraph></description>
          </type>
        </return>
      </type>
    </overloads>
  </type>`;
  const md = xmlToMarkdown(xml, "fonto-curated-text-in-node-4623872061c2");
  assert.match(md, /- Returns `xs:string\?` — A string containing the curated text\./);
  assert.match(md, /- Returns `xs:integer` — A count\./);
});

test("API page: optional return type that is a union is parenthesised", () => {
  const xml = `<type>
    <name>myFunction</name>
    <return>
      <type>
        <restrict optional="true">
          <restrict type="union">
            <type base="string"/>
            <type base="number"/>
          </restrict>
        </restrict>
      </type>
    </return>
  </type>`;
  const md = xmlToMarkdown(xml, "api/my-function");
  assert.match(md, /\*\*Returns:\*\* `\(string \| number\)\?`/);
});

test("API page: source element rendered as source file line", () => {
  const xml = `<type>
    <name>FxButton</name>
    <source export="default">fontoxml-fx/src/FxButton.ts</source>
  </type>`;
  const md = xmlToMarkdown(xml, "fxbutton-abc");
  assert.match(md, /Source file: `fontoxml-fx\/src\/FxButton\.ts`/);
});

test("API page: code-phrase in description renders as inline code", () => {
  const xml = `<type>
    <name>FxButton</name>
    <description>
      <paragraph>Use <code-phrase>operationState.active</code-phrase> to check state.</paragraph>
    </description>
  </type>`;
  const md = xmlToMarkdown(xml, "fxbutton-abc");
  assert.match(md, /`operationState\.active`/);
});

test("API page: link elements in description render as Markdown links", () => {
  const xml = `<type>
    <name>FxButton</name>
    <description>
      <paragraph>A <link reference="/latest/button-abc">Button</link> component.</paragraph>
    </description>
  </type>`;
  const md = xmlToMarkdown(xml, "fxbutton-abc");
  assert.match(md, /\[Button\]\(https:\/\/documentation\.fontoxml\.com\/latest\/button-abc\)/);
});

test("API page: string enum prop shows allowed values joined by pipe", () => {
  const xml = `<type>
    <name>FxButton</name>
    <arguments>
      <type id="id-1">
        <name>type</name>
        <restrict optional="true">
          <type base="string">
            <value serialization="json">"default"</value>
            <value serialization="json">"primary"</value>
            <value serialization="json">"warning"</value>
          </type>
        </restrict>
        <description><paragraph>Button style.</paragraph></description>
      </type>
    </arguments>
  </type>`;
  const md = xmlToMarkdown(xml, "fxbutton-abc");
  assert.match(md, /\*\*Type:\*\* `"default" \| "primary" \| "warning"`/);
});

test("API page: generic type prop renders as Array<T>", () => {
  const xml = `<type>
    <name>FxList</name>
    <arguments>
      <type id="id-1">
        <name>items</name>
        <restrict>
          <restrict type="generic">
            <type><name>Array</name></type>
            <type reference="/latest/fxitem-abc"><name>FxItem</name></type>
          </restrict>
        </restrict>
        <description><paragraph>List items.</paragraph></description>
      </type>
    </arguments>
  </type>`;
  const md = xmlToMarkdown(xml, "fxlist-abc");
  assert.match(md, /\*\*Type:\*\* `Array<FxItem>`/);
});

test("API page: callback parameter renders as () => void, not plain void", () => {
  const xml = `<type>
    <name>DocumentsManager</name>
    <members>
      <type>
        <name>addDocumentChangeCallback</name>
        <restrict><type base="function"/></restrict>
        <arguments>
          <type><name>documentId</name><restrict><type><name>DocumentId</name></type></restrict></type>
          <type><name>callback</name><restrict><restrict type="function"><type base="void"/></restrict></restrict></type>
        </arguments>
        <return>
          <type>
            <restrict><restrict type="function"><type base="void"/></restrict></restrict>
            <description><paragraph>call to remove the callback</paragraph></description>
          </type>
        </return>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "documentsmanager-abc");
  assert.match(md, /- `callback`: `\(\) => void`/);
  assert.match(md, /\*\*Returns:\*\* `\(\) => void` — call to remove the callback/);
});

test("API page: callback parameter with complex return type renders as () => Promise<...>", () => {
  const xml = `<type>
    <name>Foo</name>
    <members>
      <type>
        <name>addPreventCallback</name>
        <restrict><type base="function"/></restrict>
        <arguments>
          <type>
            <name>callback</name>
            <restrict>
              <restrict type="function">
                <restrict type="generic">
                  <type><name>Promise</name></type>
                  <restrict type="union">
                    <type base="undefined"/>
                    <type base="void"/>
                  </restrict>
                </restrict>
              </restrict>
            </restrict>
          </type>
        </arguments>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "foo-abc");
  assert.match(md, /- `callback`: `\(\) => Promise<undefined \| void>`/);
});

test("API page: type-literal member with sub-members renders as inline object type", () => {
  const xml = `<type>
    <name>XPathObserverOptions</name>
    <members>
      <type>
        <name>variables</name>
        <restrict optional="true">
          <type base="type-literal"/>
        </restrict>
        <description>
          <paragraph>Extra variables for the XPath.</paragraph>
        </description>
        <members>
          <type>
            <name>[s: string]</name>
            <restrict>
              <type><name>XQConvertibleValue</name></type>
            </restrict>
          </type>
        </members>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "xpathobserveroptions-abc");
  assert.match(md, /### `variables`/);
  assert.match(md, /\*\*Type:\*\* `\{ \[s: string\]: XQConvertibleValue \}`/);
  assert.match(md, /Extra variables for the XPath\./);
  assert.doesNotMatch(md, /\*type-literal\*/);
});

test("API page: type-literal member without sub-members still shows type label", () => {
  const xml = `<type>
    <name>Foo</name>
    <members>
      <type>
        <name>data</name>
        <restrict>
          <type base="type-literal"/>
        </restrict>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "foo-abc");
  assert.match(md, /\*type-literal\*/);
});

test("API page: related pages deduplication", () => {
  const xml = `<type>
    <name>MyApi</name>
    <members>
      <type>
        <name>foo</name>
        <restrict><type reference="/latest/api/other-api"/></restrict>
      </type>
      <type>
        <name>bar</name>
        <restrict><type reference="/latest/api/other-api"/></restrict>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "api/my-api");
  const matches = [...md.matchAll(/api\/other-api/g)];
  assert.equal(matches.length, 1, "related page should appear only once");
});

test("API page: component props with required, optional, union, and simple types", () => {
  const xml = `<type>
    <name>FxProfileChip</name>
    <arguments>
      <type id="id-1">
        <name>profileId</name>
        <restrict>
          <restrict type="union">
            <type reference="/latest/profileid-abc"><name>ProfileId</name></type>
            <type base="null"/>
          </restrict>
        </restrict>
        <description><paragraph>ID of the profile.</paragraph></description>
      </type>
      <type id="id-2">
        <name>isCondensed</name>
        <restrict optional="true">
          <type base="boolean"/>
        </restrict>
        <description><paragraph>Show condensed chip.</paragraph></description>
      </type>
    </arguments>
  </type>`;
  const md = xmlToMarkdown(xml, "fxprofilechip-abc");
  assert.match(md, /## Component props/);
  assert.match(md, /### `profileId`/);
  assert.match(md, /\*Required\*/);
  assert.match(md, /\*\*Type:\*\* `ProfileId \| null`/);
  assert.match(md, /ID of the profile\./);
  assert.match(md, /### `isCondensed`/);
  assert.match(md, /\*Optional\*/);
  assert.match(md, /\*\*Type:\*\* `boolean`/);
  assert.match(md, /Show condensed chip\./);
});

test("API page: related pages excludes self-references", () => {
  const xml = `<type>
    <name>MyApi</name>
    <members>
      <type>
        <name>foo</name>
        <restrict><type reference="/latest/api/my-api#some-anchor"/></restrict>
      </type>
    </members>
  </type>`;
  const md = xmlToMarkdown(xml, "api/my-api");
  assert.doesNotMatch(md, /## Related pages/);
});

// ---------------------------------------------------------------------------
// DITA page tests  (topic / task / concept / reference roots)
// ---------------------------------------------------------------------------

test("DITA topic: title, source line, shortdesc", () => {
  const xml = `<topic id="t1">
    <title>Getting Started</title>
    <shortdesc>A quick overview.</shortdesc>
    <body/>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/getting-started");
  assert.match(md, /^# Getting Started/);
  assert.match(md, /Source: https:\/\/documentation\.fontoxml\.com\/latest\/guide\/getting-started/);
  assert.match(md, /> A quick overview\./);
});

test("DITA topic: body paragraphs", () => {
  const xml = `<topic id="t1">
    <title>Overview</title>
    <body>
      <p>First body paragraph.</p>
      <p>Second body paragraph.</p>
    </body>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/overview");
  assert.match(md, /First body paragraph\./);
  assert.match(md, /Second body paragraph\./);
});

test("DITA task: steps rendered as ordered list", () => {
  const xml = `<task id="t1">
    <title>Install Plugin</title>
    <taskbody>
      <steps>
        <step><cmd>Download the package.</cmd></step>
        <step><cmd>Run the installer.</cmd><info><p>Follow the on-screen prompts.</p></info></step>
      </steps>
    </taskbody>
  </task>`;
  const md = xmlToMarkdown(xml, "tasks/install");
  assert.match(md, /### Steps/);
  assert.match(md, /1\. Download the package\./);
  assert.match(md, /1\. Run the installer\./);
  assert.match(md, /Follow the on-screen prompts\./);
});

test("DITA reference: section with title and paragraphs", () => {
  const xml = `<reference id="r1">
    <title>Configuration Options</title>
    <refbody>
      <section>
        <title>Required settings</title>
        <p>You must set the apiKey option.</p>
      </section>
    </refbody>
  </reference>`;
  const md = xmlToMarkdown(xml, "ref/config");
  assert.match(md, /### Required settings/);
  assert.match(md, /You must set the apiKey option\./);
});

test("DITA topic: nav figures rendered as topics list", () => {
  const xml = `<topic id="t1">
    <title>Home</title>
    <body>
      <div>
        <fig>
          <title>Getting Started</title>
          <desc><p>Learn the basics.</p></desc>
          <data href="/latest/guide/start"/>
        </fig>
        <fig>
          <title>Advanced</title>
          <desc><p>Deep dives.</p></desc>
          <data href="/latest/guide/advanced"/>
        </fig>
      </div>
    </body>
  </topic>`;
  const md = xmlToMarkdown(xml, "home");
  assert.match(md, /### Topics/);
  assert.match(md, /\[Getting Started\]/);
  assert.match(md, /Learn the basics\./);
  assert.match(md, /\[Advanced\]/);
});

test("DITA topic: code examples section", () => {
  const xml = `<concept id="c1">
    <title>Example</title>
    <conbody>
      <codeblock>import fontoXml from 'fonto';</codeblock>
    </conbody>
  </concept>`;
  const md = xmlToMarkdown(xml, "guide/example");
  assert.match(md, /## Examples/);
  assert.match(md, /```\nimport fontoXml from 'fonto';\n```/);
});

test("DITA topic: codeblock with xml:lang renders with the fence language tag", () => {
  const xml = `<concept id="c1">
    <title>Example</title>
    <conbody>
      <codeblock xml:lang="x-code-json">{"key": "value"}</codeblock>
      <codeblock xml:lang="x-code-shell">npm install fontoxml</codeblock>
      <fig><title>Config</title><codeblock xml:lang="x-code-tsx">&lt;Widget /&gt;</codeblock></fig>
    </conbody>
  </concept>`;
  const md = xmlToMarkdown(xml, "guide/example");
  assert.match(md, /```json\n\{"key": "value"\}\n```/);
  assert.match(md, /```shell\nnpm install fontoxml\n```/);
  assert.match(md, /```tsx\n<Widget \/>\n```/);
});

test("DITA task: prereq/context/result render with labels, in place, and log no skip warnings", () => {
  const xml = `<task id="t1">
    <title>Configure the masthead</title>
    <taskbody>
      <prereq>
        <p>You need the following things before starting:</p>
        <ul><li><p>A valid license. <xref format="dita" href="/latest/fonto-editor-352846dc93f6">Get started</xref>.</p></li></ul>
      </prereq>
      <context>
        <p>This guide uses the base editor.</p>
        <note><p>Masthead files live in <codeph>editor-masthead</codeph>.</p></note>
      </context>
      <steps><step><cmd>Do the thing.</cmd></step></steps>
      <result><p>All done!</p></result>
    </taskbody>
  </task>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "guide/masthead"); });
  assert.match(md, /\*\*Prerequisites\*\*\n\nYou need the following things before starting:/);
  assert.match(md, /- A valid license\. \[Get started\]\(https:\/\/documentation\.fontoxml\.com\/latest\/fonto-editor-352846dc93f6\)\./);
  assert.match(md, /\*\*Context\*\*\n\nThis guide uses the base editor\./);
  assert.match(md, /> \*\*Note\*\*\n> Masthead files live in `editor-masthead`\./);
  assert.match(md, /### Steps\n\n1\. Do the thing\./);
  assert.match(md, /\*\*Result\*\*\n\nAll done!/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("DITA topic: top-level ul/ol/table/div/object render and log no skip warnings", () => {
  const xml = `<topic id="t1">
    <title>Guide</title>
    <body>
      <ul><li><p>First bullet.</p></li><li><p>Second bullet with <codeph>code</codeph>.</p></li></ul>
      <ol><li><p>Step one.</p></li></ol>
      <table><tgroup cols="2"><colspec colname="a"/><colspec colname="b"/><thead><row><entry>a</entry><entry>b</entry></row></thead><tbody><row><entry>1</entry><entry>2</entry></row></tbody></tgroup></table>
      <div><fig><title>Nav panel</title><desc><p>Panel description.</p></desc><data href="/latest/other-abc"/></fig><p>Loose paragraph in a div.</p></div>
      <fig><object data="//player.vimeo.com/video/937574724"/></fig>
    </body>
  </topic>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "guide/x"); });
  assert.match(md, /- First bullet\.\n- Second bullet with `code`\./);
  assert.match(md, /1\. Step one\./);
  assert.match(md, /\| a \| b \|\n\| --- \| --- \|\n\| 1 \| 2 \|/);
  assert.match(md, /Loose paragraph in a div\./);
  assert.match(md, /### Topics\n\n\*\*\[Nav panel\]\(https:\/\/documentation\.fontoxml\.com\/latest\/other-abc\)\*\*\nPanel description\./);
  assert.match(md, /- \[Embedded media\]\(https:\/\/player\.vimeo\.com\/video\/937574724\)/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("DITA task: faqlist renders as an FAQ section and logs no skip warning", () => {
  const xml = `<task id="t1">
    <title>Set up</title>
    <taskbody><steps><step><cmd>Install FDT.</cmd></step></steps></taskbody>
    <faqlist>
      <title>Frequently asked questions</title>
      <faqlistbody>
        <faq>
          <question>What is the best IDE for configuring Fonto?</question>
          <answer><p>Any IDE that handles <codeph>JavaScript</codeph> well. See <xref format="html" href="https://code.visualstudio.com/" scope="external">VS Code</xref>.</p></answer>
        </faq>
        <faq>
          <question>Will FDT work in my terminal?</question>
          <answer><p>Yes.</p><ul><li><p>Make sure it is on your <codeph>PATH</codeph>.</p></li></ul></answer>
        </faq>
      </faqlistbody>
    </faqlist>
  </task>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "guide/setup"); });
  assert.match(md, /## Frequently asked questions/);
  assert.match(md, /\*\*What is the best IDE for configuring Fonto\?\*\*/);
  assert.match(md, /Any IDE that handles `JavaScript` well\. See \[VS Code\]\(https:\/\/code\.visualstudio\.com\/\)\./);
  assert.match(md, /\*\*Will FDT work in my terminal\?\*\*\n\nYes\.\n\n- Make sure it is on your `PATH`\./);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("DITA topic: simpletable rendered as Markdown table with inline codeph", () => {
  const xml = `<topic id="t1">
    <title>Files</title>
    <body>
      <simpletable>
        <sthead>
          <stentry><p>Name</p></stentry>
          <stentry><p>Purpose</p></stentry>
        </sthead>
        <strow>
          <stentry><p><codeph>config/</codeph></p></stentry>
          <stentry><p>Configuration directory.</p></stentry>
        </strow>
        <strow>
          <stentry><p><codeph>src/</codeph></p></stentry>
          <stentry><p>Source files.</p></stentry>
        </strow>
      </simpletable>
    </body>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/files");
  assert.match(md, /\| Name \| Purpose \|/);
  assert.match(md, /\| --- \| --- \|/);
  assert.match(md, /\| `config\/` \| Configuration directory\. \|/);
  assert.match(md, /\| `src\/` \| Source files\. \|/);
});

test("DITA reference: simpletable inside section", () => {
  const xml = `<reference id="r1">
    <title>Config</title>
    <refbody>
      <section>
        <title>Options</title>
        <simpletable>
          <sthead>
            <stentry><p>Key</p></stentry>
            <stentry><p>Type</p></stentry>
          </sthead>
          <strow>
            <stentry><p>apiKey</p></stentry>
            <stentry><p>string</p></stentry>
          </strow>
        </simpletable>
      </section>
    </refbody>
  </reference>`;
  const md = xmlToMarkdown(xml, "ref/config");
  assert.match(md, /\| Key \| Type \|/);
  assert.match(md, /\| --- \| --- \|/);
  assert.match(md, /\| apiKey \| string \|/);
});

test("DITA topic: missing title falls back to slug", () => {
  const xml = `<topic id="t1"><body/></topic>`;
  const md = xmlToMarkdown(xml, "guide/some-page");
  assert.match(md, /^# guide\/some-page/);
});

// ---------------------------------------------------------------------------
// DITA nested topics (compound-topic pattern — e.g. one <topic> per REST
// endpoint on a contract page). Regression coverage for a bug where content
// under a nested <topic> was silently dropped: only the root topic's own
// <body> was ever rendered.
// ---------------------------------------------------------------------------

test("DITA topic: nested topics render as headings at increasing depth", () => {
  const xml = `<topic id="t1">
    <title>Root</title>
    <body><p>Intro.</p></body>
    <topic id="t2">
      <title>Level 1</title>
      <body><p>One.</p></body>
      <topic id="t3">
        <title>Level 2</title>
        <body><p>Two.</p></body>
      </topic>
    </topic>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/nested");
  assert.match(md, /^# Root/);
  assert.match(md, /Intro\./);
  assert.match(md, /## Level 1/);
  assert.match(md, /One\./);
  assert.match(md, /### Level 2/);
  assert.match(md, /Two\./);
});

test("DITA topic: codeblock inside a nested topic's fig renders in place, not duplicated", () => {
  const xml = `<topic id="t1">
    <title>Root</title>
    <topic id="t2">
      <title>Response</title>
      <body><fig><codeblock>{"a": 1}</codeblock></fig></body>
    </topic>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/nested-code");
  const occurrences = [...md.matchAll(/\{"a": 1\}/g)];
  assert.equal(occurrences.length, 1, "codeblock content should appear exactly once");
  assert.match(md, /## Response[\s\S]*```\n\{"a": 1\}\n```/);
});

test("DITA topic: simpletable inside a nested topic", () => {
  const xml = `<topic id="t1">
    <title>Root</title>
    <topic id="t2">
      <title>Parameters</title>
      <body>
        <simpletable>
          <sthead><stentry><p>Name</p></stentry><stentry><p>Type</p></stentry></sthead>
          <strow><stentry><p>documentId</p></stentry><stentry><p>string</p></stentry></strow>
        </simpletable>
      </body>
    </topic>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/nested-table");
  assert.match(md, /\| Name \| Type \|/);
  assert.match(md, /\| documentId \| string \|/);
});

test("DITA topic: CALS table with a spanning caption row above the real header row", () => {
  const xml = `<topic id="t1">
    <title>Root</title>
    <topic id="t2">
      <title>Status code 200</title>
      <body>
        <table frame="all">
          <tgroup cols="2">
            <colspec colname="column-1" colnum="1"/>
            <colspec colname="column-2" colnum="2"/>
            <thead>
              <row><entry namest="column-1" nameend="column-2"><p>body</p></entry></row>
              <row><entry colname="column-1"><p>parameter</p></entry><entry colname="column-2"><p>type</p></entry></row>
            </thead>
            <tbody>
              <row><entry colname="column-1"><p>id</p></entry><entry colname="column-2"><p>string</p></entry></row>
            </tbody>
          </tgroup>
        </table>
      </body>
    </topic>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/cals-table");
  assert.match(md, /\*\*body\*\*/);
  assert.match(md, /\| parameter \| type \|/);
  assert.match(md, /\| --- \| --- \|/);
  assert.match(md, /\| id \| string \|/);
});

test("DITA topic: note renders as a blockquote, at body root and inside a nested topic", () => {
  const xml = `<topic id="t1">
    <title>Root</title>
    <body><note><p>Top-level callout.</p></note></body>
    <topic id="t2">
      <title>Sub</title>
      <body><note><p>Nested callout.</p></note></body>
    </topic>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/notes");
  const noteHeadings = [...md.matchAll(/> \*\*Note\*\*/g)];
  assert.equal(noteHeadings.length, 2);
  assert.match(md, /> Top-level callout\./);
  assert.match(md, /> Nested callout\./);
});

test("DITA topic: xref renders as a Markdown link, both internal and external", () => {
  const xml = `<topic id="t1">
    <title>Root</title>
    <body>
      <p>See <xref format="dita" href="/latest/other-page-abc">this page</xref> and <xref format="html" scope="external" href="https://example.com/docs">external docs</xref>.</p>
    </body>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/xrefs");
  assert.match(md, /\[this page\]\(https:\/\/documentation\.fontoxml\.com\/latest\/other-page-abc\)/);
  assert.match(md, /\[external docs\]\(https:\/\/example\.com\/docs\)/);
});

test("DITA topic: bold text renders as Markdown bold", () => {
  const xml = `<topic id="t1">
    <title>Root</title>
    <body><p>The <b>documentId</b> parameter is required.</p></body>
  </topic>`;
  const md = xmlToMarkdown(xml, "guide/bold");
  assert.match(md, /The \*\*documentId\*\* parameter is required\./);
});

// ---------------------------------------------------------------------------
// Render warnings (empty pages, skipped elements) — emitted as structured
// JSON logs with severity WARNING, picked up by Cloud Logging on Cloud Run
// ---------------------------------------------------------------------------

function captureWarnings(fn) {
  const warnings = [];
  const original = console.log;
  console.log = (line) => { try { warnings.push(JSON.parse(line)); } catch { /* not a structured log */ } };
  try { fn(); } finally { console.log = original; }
  return warnings.filter(w => w.severity === "WARNING");
}

test("warning: a page that renders empty logs an empty_page warning with slug and root element", () => {
  // An unknown root element is neither <type>, <operation>, nor DITA, so it
  // renders to the header only and its children are reported as skipped.
  const xml = `<custom-widget>
    <name>my-widget</name>
    <summary><paragraph>Opens the widget.</paragraph></summary>
    <arguments><type><name>options</name><description><paragraph>The options.</paragraph></description></type></arguments>
    <steps><step>MyWidget</step></steps>
  </custom-widget>`;
  const warnings = captureWarnings(() => xmlToMarkdown(xml, "my-widget-abc"));
  const empty = warnings.filter(w => w.type === "empty_page");
  assert.equal(empty.length, 1);
  assert.equal(empty[0].slug, "my-widget-abc");
  assert.equal(empty[0].rootElement, "custom-widget");
  const skipped = warnings.filter(w => w.type === "element_skipped").map(w => w.element);
  assert.ok(skipped.includes("summary"), "summary should be reported as skipped");
  assert.ok(skipped.includes("arguments"), "arguments should be reported as skipped");
  assert.ok(skipped.includes("steps"), "steps should be reported as skipped");
});

test("warning: a page with real content logs no warnings", () => {
  const xml = `<topic id="t1"><title>Overview</title><body><p>Some text.</p></body></topic>`;
  const warnings = captureWarnings(() => xmlToMarkdown(xml, "guide/overview"));
  assert.deepEqual(warnings, []);
});

test("warning: unhandled body element with text is logged as skipped, textless elements are not", () => {
  const xml = `<topic id="t1"><title>Root</title>
    <topic id="t2"><title>Sub</title><body>
      <p>Kept.</p>
      <dl><dlentry><dt>Term</dt><dd>Definition text.</dd></dlentry></dl>
      <image href="pic.png"/>
    </body></topic>
  </topic>`;
  const warnings = captureWarnings(() => xmlToMarkdown(xml, "guide/dl"));
  const skipped = warnings.filter(w => w.type === "element_skipped");
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].element, "dl");
  assert.equal(skipped[0].context, "body");
  assert.equal(skipped[0].slug, "guide/dl");
  assert.match(skipped[0].text, /Definition text/);
});

test("warning: unhandled root child of an API page (see-also) is logged as skipped", () => {
  const xml = `<type>
    <name>MyApi</name>
    <description><paragraph>Docs.</paragraph></description>
    <see-also><link reference="/latest/other-abc">Other</link></see-also>
  </type>`;
  const warnings = captureWarnings(() => xmlToMarkdown(xml, "api/my-api"));
  const skipped = warnings.filter(w => w.type === "element_skipped");
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].element, "see-also");
  assert.equal(skipped[0].context, "root");
  assert.equal(warnings.filter(w => w.type === "empty_page").length, 0);
});

test("API page: related-links render internal targets once as related pages and external ones as links, without a skip warning", () => {
  const xml = `<type>
    <name>MyApi</name>
    <description><paragraph>Docs.</paragraph></description>
    <related-links>
      <related-link><paragraph><link reference="/latest/blueprint-31a709967c69">Blueprint</link></paragraph></related-link>
      <related-link><paragraph><link reference="https://developer.mozilla.org/en/docs/Web/API/Node">MDN Node</link></paragraph></related-link>
    </related-links>
  </type>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "api/my-api"); });
  assert.match(md, /## Related pages\n- blueprint-31a709967c69\n/);
  assert.equal(md.match(/blueprint-31a709967c69/g).length, 1, "internal target should be listed exactly once");
  assert.match(md, /## External links\n\n- \[MDN Node\]\(https:\/\/developer\.mozilla\.org\/en\/docs\/Web\/API\/Node\)\n/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("DITA topic: related-links render as related pages plus external links, without a skip warning", () => {
  const xml = `<topic id="t1">
    <title>Guide</title>
    <body><p>Some text.</p></body>
    <related-links>
      <related-link><paragraph><link reference="/latest/fonto-editor-352846dc93f6">Fonto Editor</link></paragraph></related-link>
      <related-link><paragraph><link reference="https://example.com/docs">External docs</link></paragraph></related-link>
    </related-links>
  </topic>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "guide/x"); });
  assert.match(md, /## Related pages\n\n- fonto-editor-352846dc93f6\n/);
  assert.match(md, /## External links\n\n- \[External docs\]\(https:\/\/example\.com\/docs\)\n/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("warning: member without a name is logged as skipped", () => {
  const xml = `<type>
    <name>MyApi</name>
    <description><paragraph>Docs.</paragraph></description>
    <members><type><description><paragraph>Orphan member docs.</paragraph></description></type></members>
  </type>`;
  const warnings = captureWarnings(() => xmlToMarkdown(xml, "api/my-api"));
  const skipped = warnings.filter(w => w.type === "element_skipped");
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].context, "members");
});

test("warning: non-paragraph/list child of a description is logged as skipped", () => {
  const xml = `<type>
    <name>MyApi</name>
    <description><paragraph>Docs.</paragraph><note><p>A note inside a description.</p></note></description>
  </type>`;
  const warnings = captureWarnings(() => xmlToMarkdown(xml, "api/my-api"));
  const skipped = warnings.filter(w => w.type === "element_skipped");
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].element, "note");
  assert.equal(skipped[0].context, "description");
});

// ---------------------------------------------------------------------------
// Operation page tests  (<operation> | <operation-step> root)
// ---------------------------------------------------------------------------

test("operation page: renders name, source, summary, description, user-facing, parameters, steps, examples and related pages", () => {
  const xml = `<operation sdk="true">
    <name>delete-node</name>
    <source>fontoxml-base-flow/src/operations.json</source>
    <summary><paragraph>Delete the node referenced by the <code-phrase>contextNodeId</code-phrase> parameter.</paragraph></summary>
    <description>
      <paragraph>Use the trash-can icon for any operation that uses this operation.</paragraph>
      <heading level="1">Example</heading>
      <code-block>{"delete-my-node": { "steps": { "type": "operation/delete-node" } }}</code-block>
    </description>
    <user-facing><label localized="true">Delete</label><description localized="true">Delete the node.</description><icon>trash-can</icon></user-facing>
    <arguments>
      <type id="id-1">
        <name>contextNodeId</name>
        <restrict><type reference="/latest/nodeid-6f23070e6f8f"><name>NodeId</name></type></restrict>
        <description><paragraph>The node which will be deleted.</paragraph></description>
      </type>
      <type id="id-2">
        <name>optionalThing</name>
        <restrict optional="true"><type base="string"/></restrict>
      </type>
    </arguments>
    <steps><step unresolved="true">delete-node</step></steps>
    <inbound-references><inbound-reference reference="/latest/operations-5a5f9ba5c6d8" type="dita">Operations</inbound-reference></inbound-references>
  </operation>`;
  const md = xmlToMarkdown(xml, "delete-node-d653715c7235");
  assert.match(md, /^# delete-node-d653715c7235/);
  assert.match(md, /Source: https:\/\/documentation\.fontoxml\.com\/latest\/delete-node-d653715c7235/);
  assert.match(md, /## delete-node/);
  assert.match(md, /\*Source file: `fontoxml-base-flow\/src\/operations\.json`\*/);
  assert.match(md, /> Delete the node referenced by the `contextNodeId` parameter\./);
  assert.match(md, /Use the trash-can icon for any operation that uses this operation\./);
  assert.match(md, /\*\*Example\*\*/);
  assert.match(md, /## User-facing/);
  assert.match(md, /- \*\*Label:\*\* Delete/);
  assert.match(md, /- \*\*Description:\*\* Delete the node\./);
  assert.match(md, /- \*\*Icon:\*\* `trash-can`/);
  assert.match(md, /## Parameters/);
  assert.match(md, /### `contextNodeId`/);
  assert.match(md, /\*Required\*/);
  assert.match(md, /\*\*Type:\*\* `NodeId`/);
  assert.match(md, /The node which will be deleted\./);
  assert.match(md, /### `optionalThing`/);
  assert.match(md, /\*Optional\*/);
  assert.match(md, /\*\*Type:\*\* `string`/);
  assert.match(md, /## Steps/);
  assert.match(md, /- `delete-node`/);
  assert.match(md, /## Examples/);
  assert.match(md, /## Examples\n\n```\n{\"delete-my-node\":[\s\S]*operation\/delete-node[\s\S]*\n```/);
  assert.match(md, /## Related pages/);
  assert.match(md, /- operations-5a5f9ba5c6d8/);
});

test("operation page: code-block with a language attribute renders with the fence language tag", () => {
  const xml = `<operation>
    <name>delete-node</name>
    <description>
      <code-block language="json">{"delete-my-node": { "steps": { "type": "operation/delete-node" } }}</code-block>
    </description>
  </operation>`;
  const md = xmlToMarkdown(xml, "delete-node-d653715c7235");
  assert.match(md, /## Examples\n\n```json\n\{"delete-my-node":[\s\S]*\n```/);
});

test("operation page: <returns> and <alternatives> render and log no skip warnings", () => {
  const xml = `<operation>
    <name>open-image-browser-modal</name>
    <summary><paragraph>Opens the image browser.</paragraph></summary>
    <returns>
      <type>
        <name>selectedImageId</name>
        <restrict><type reference="/latest/assetid-52a08ccd53e4"><name>AssetId</name></type></restrict>
        <description><paragraph>The remoteId of the selected image.</paragraph></description>
      </type>
    </returns>
    <alternatives>
      <operation unresolved="true"><name>_insert-text-in-fds</name></operation>
      <operation unresolved="true"><name>_insert-text-in-content-view</name></operation>
    </alternatives>
  </operation>`;
  let md;
  const warnings = captureWarnings(() => { md = xmlToMarkdown(xml, "open-image-browser-modal-7d68b1d4b789"); });
  assert.match(md, /## Returns\n\n- `selectedImageId` \(`AssetId`\) — The remoteId of the selected image\./);
  assert.match(md, /## Alternatives\n\nThis operation groups the following alternative operations:\n\n- `_insert-text-in-fds`\n- `_insert-text-in-content-view`/);
  assert.deepEqual(warnings.filter(w => w.type === "element_skipped"), []);
});

test("operation page: renders without any warnings", () => {
  const xml = `<operation>
    <name>merge-selected-cells</name>
    <source>fontoxml-table-flow/src/operations.json</source>
    <summary><paragraph>Merge the selected cells.</paragraph></summary>
    <steps><step unresolved="true">merge-selected-cells</step></steps>
  </operation>`;
  const warnings = captureWarnings(() => xmlToMarkdown(xml, "merge-selected-cells-e4624365c937"));
  assert.deepEqual(warnings, []);
});

test("operation-step page: renders the step type attribute, source file, summary, description and return type", () => {
  const xml = `<operation-step type="transform">
    <name>setContextNodeIdToSelectionAncestor</name>
    <source export="default">fontoxml-base-flow/src/transforms/setContextNodeIdToSelectionAncestor.ts</source>
    <summary><paragraph>Set the <code-phrase>contextNodeId</code-phrase> step data.</paragraph></summary>
    <description><paragraph>Commonly used in operations triggered from the toolbar.</paragraph></description>
    <return>
      <type>
        <restrict><type base="OperationStepData"/></restrict>
        <description><paragraph>The step data with contextNodeId set.</paragraph></description>
      </type>
    </return>
  </operation-step>`;
  const md = xmlToMarkdown(xml, "setcontextnodeidtoselectionancestor-6cdc9efba01b");
  assert.match(md, /## setContextNodeIdToSelectionAncestor/);
  assert.match(md, /\*Step type: transform\*/);
  assert.match(md, /\*Source file: `fontoxml-base-flow\/src\/transforms\/setContextNodeIdToSelectionAncestor\.ts`\*/);
  assert.match(md, /> Set the `contextNodeId` step data\./);
  assert.match(md, /Commonly used in operations triggered from the toolbar\./);
  assert.match(md, /\*\*Returns:\*\* `OperationStepData` — The step data with contextNodeId set\./);
});

test("operation page: link with an absolute URL is not prefixed with the docs base", () => {
  const xml = `<operation>
    <name>table-insert</name>
    <description><paragraph>If needed, <link reference="https://xpath.playground.fontoxml.com/?x=1">consider using XQuery</link>.</paragraph></description>
  </operation>`;
  const md = xmlToMarkdown(xml, "table-insert-df77dfdbc80c");
  assert.match(md, /\[consider using XQuery\]\(https:\/\/xpath\.playground\.fontoxml\.com\/\?x=1\)/);
  assert.doesNotMatch(md, /documentation\.fontoxml\.comhttps/);
});

// ---------------------------------------------------------------------------
// mcp.js exports
// ---------------------------------------------------------------------------

test("mcp.js exports MCP_TOOLS as a non-empty array", () => {
  assert.ok(Array.isArray(MCP_TOOLS));
  assert.ok(MCP_TOOLS.length > 0);
  for (const tool of MCP_TOOLS) {
    assert.ok(tool.name, "each tool has a name");
    assert.ok(tool.description, "each tool has a description");
    assert.ok(tool.inputSchema, "each tool has an inputSchema");
  }
});

test("mcp.js exports MCP_RESOURCES as a non-empty array", () => {
  assert.ok(Array.isArray(MCP_RESOURCES));
  assert.ok(MCP_RESOURCES.length > 0);
  for (const resource of MCP_RESOURCES) {
    assert.ok(resource.uri, "each resource has a uri");
    assert.ok(resource.name, "each resource has a name");
  }
});

test("mcp.js exports MCP_RESOURCE_TEMPLATES as a non-empty array", () => {
  assert.ok(Array.isArray(MCP_RESOURCE_TEMPLATES));
  assert.ok(MCP_RESOURCE_TEMPLATES.length > 0);
  for (const tpl of MCP_RESOURCE_TEMPLATES) {
    assert.ok(tpl.uriTemplate, "each template has a uriTemplate");
    assert.ok(tpl.name, "each template has a name");
  }
});

test("mcp.js exports handleMcpRequest as a function", () => {
  assert.strictEqual(typeof handleMcpRequest, "function");
});

// ---------------------------------------------------------------------------
// mcp.js protocol era handling — legacy initialize handshake vs. the
// 2026-07-28 "modern" per-request revision (dual-era server)
// ---------------------------------------------------------------------------

function modernMeta(overrides = {}) {
  return {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientCapabilities": {},
    ...overrides,
  };
}

test("legacy initialize handshake is unaffected", async () => {
  const { status, body } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  assert.strictEqual(status, 200);
  assert.strictEqual(body.result.protocolVersion, "2025-03-26");
  assert.strictEqual(body.result.serverInfo.name, "fonto-docs");
});

test("legacy ping answers with an empty result", async () => {
  const { status, body } = await handleMcpRequest({ jsonrpc: "2.0", id: 7, method: "ping" });
  assert.strictEqual(status, 200);
  assert.deepStrictEqual(body, { jsonrpc: "2.0", id: 7, result: {} });
});

test("modern ping is method-not-found (removed in 2026-07-28)", async () => {
  const meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "ping" };
  const { status, body } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "ping", params: { _meta: meta } }, headers);
  assert.strictEqual(status, 404);
  assert.strictEqual(body.error.code, -32601);
});

test("legacy tools/list carries no modern envelope fields", async () => {
  const { status, body } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.strictEqual(status, 200);
  assert.ok(Array.isArray(body.result.tools));
  assert.strictEqual(body.result.resultType, undefined);
  assert.strictEqual(body.result.ttlMs, undefined);
});

test("legacy client's post-initialize requests carry MCP-Protocol-Version too, and are still handled as legacy", async () => {
  // Real 2025-06-18 (and earlier) clients — Claude Desktop, Claude Code,
  // Cursor — are required to send the MCP-Protocol-Version header on every
  // request after `initialize`, using the version that was negotiated in
  // the handshake (this server always negotiates "2025-03-26"). That header
  // must not be mistaken for the unrelated modern per-request envelope.
  const headers = { "mcp-protocol-version": "2025-03-26" };
  const { status, body } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, headers);
  assert.strictEqual(status, 200);
  assert.ok(Array.isArray(body.result.tools));
  assert.strictEqual(body.result.resultType, undefined);
  assert.strictEqual(body.error, undefined);
});

test("modern tools/list is enriched with resultType, cache hints, and serverInfo", async () => {
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" };
  const req = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta() } };
  const { status, body } = await handleMcpRequest(req, headers);
  assert.strictEqual(status, 200);
  assert.strictEqual(body.result.resultType, "complete");
  assert.ok(Array.isArray(body.result.tools));
  assert.strictEqual(typeof body.result.ttlMs, "number");
  assert.strictEqual(body.result.cacheScope, "public");
  assert.strictEqual(body.result._meta["io.modelcontextprotocol/serverInfo"].name, "fonto-docs");
});

test("modern resources/list is enriched the same way", async () => {
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "resources/list" };
  const req = { jsonrpc: "2.0", id: 1, method: "resources/list", params: { _meta: modernMeta() } };
  const { status, body } = await handleMcpRequest(req, headers);
  assert.strictEqual(status, 200);
  assert.strictEqual(body.result.resultType, "complete");
  assert.ok(Array.isArray(body.result.resources));
  assert.ok(Array.isArray(body.result.resourceTemplates));
});

test("server/discover works for modern clients and is unknown to legacy ones", async () => {
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "server/discover" };
  const req = { jsonrpc: "2.0", id: 1, method: "server/discover", params: { _meta: modernMeta() } };
  const modern = await handleMcpRequest(req, headers);
  assert.strictEqual(modern.status, 200);
  assert.deepStrictEqual(modern.body.result.supportedVersions, ["2026-07-28"]);
  assert.ok(modern.body.result.capabilities.tools);

  const legacy = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "server/discover" });
  assert.strictEqual(legacy.body.error.code, -32601);
});

test("initialize is unknown under the modern revision", async () => {
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "initialize" };
  const req = { jsonrpc: "2.0", id: 1, method: "initialize", params: { _meta: modernMeta() } };
  const { status, body } = await handleMcpRequest(req, headers);
  assert.strictEqual(status, 404);
  assert.strictEqual(body.error.code, -32601);
});

test("modern request missing _meta entirely is a missing-required-field error, not a header mismatch", async () => {
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" };
  const { status, body } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }, headers);
  assert.strictEqual(status, 400);
  assert.strictEqual(body.error.code, -32602);
});

test("modern request where the version header disagrees with a present _meta value is a header mismatch", async () => {
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/list" };
  const req = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta({ "io.modelcontextprotocol/protocolVersion": "2025-11-25" }) } };
  const { status, body } = await handleMcpRequest(req, headers);
  assert.strictEqual(status, 400);
  assert.strictEqual(body.error.code, -32020);
});

test("modern request with an unsupported protocol version lists what's supported", async () => {
  const headers = { "mcp-protocol-version": "1900-01-01", "mcp-method": "tools/list" };
  const req = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta({ "io.modelcontextprotocol/protocolVersion": "1900-01-01" }) } };
  const { status, body } = await handleMcpRequest(req, headers);
  assert.strictEqual(status, 400);
  assert.strictEqual(body.error.code, -32022);
  assert.deepStrictEqual(body.error.data.supported, ["2026-07-28"]);
});

test("modern request rejects a Mcp-Method header that disagrees with the body", async () => {
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "resources/list" };
  const req = { jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: modernMeta() } };
  const { status, body } = await handleMcpRequest(req, headers);
  assert.strictEqual(status, 400);
  assert.strictEqual(body.error.code, -32020);
});

test("modern tools/call requires a matching Mcp-Name header", async () => {
  const headers = { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call" };
  const req = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_pages", arguments: { keyword: "table" }, _meta: modernMeta() } };
  const { status, body } = await handleMcpRequest(req, headers);
  assert.strictEqual(status, 400);
  assert.strictEqual(body.error.code, -32020);
});

test("unknown methods are 404 under the modern revision but a plain JSON-RPC error under legacy", async () => {
  const modern = await handleMcpRequest(
    { jsonrpc: "2.0", id: 1, method: "not/a/method", params: { _meta: modernMeta() } },
    { "mcp-protocol-version": "2026-07-28", "mcp-method": "not/a/method" },
  );
  assert.strictEqual(modern.status, 404);
  assert.strictEqual(modern.body.error.code, -32601);

  const legacy = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "not/a/method" });
  assert.strictEqual(legacy.status, 200);
  assert.strictEqual(legacy.body.error.code, -32601);
});

test("notifications produce no response in either era", async () => {
  assert.strictEqual(await handleMcpRequest({ jsonrpc: "2.0", method: "notifications/initialized" }), null);
});

// ---------------------------------------------------------------------------
// lookup_api — exact-name API resolution
// ---------------------------------------------------------------------------

const page = (slug, title, ancestry) => ({ slug, title, url: `${BASE}/latest/${slug}`, product: "generated-content", ancestry });
const CATALOG = [
  page("documentsmanager-f746b3a48442", "DocumentsManager", ["Classes", "API"]),
  page("documentsmanager-49068070d10f", "documentsManager", ["Managers", "API"]),
  page("initialdocumentsmanager-58f1be56c9c3", "initialDocumentsManager", ["Managers", "API"]),
  page("createiconwidget-1234", "createIconWidget", ["Widgets", "API"]),
  page("tables-guide-5678", "Tables", ["Configure"]),
  page("tables-api-9abc", "tables", ["Families", "API"]),
];

test("normalizeApiName strips call syntax, import paths and extensions", () => {
  assert.strictEqual(normalizeApiName("  createIconWidget() "), "createIconWidget");
  assert.strictEqual(normalizeApiName("createIconWidget(name, options)"), "createIconWidget");
  assert.strictEqual(normalizeApiName("fontoxml-families/src/createIconWidget.ts"), "createIconWidget");
  assert.strictEqual(normalizeApiName("documentsManager.getNodeById"), "documentsManager.getNodeById");
});

test("findApiMatches prefers the exact-case match and keeps the other as alternative", () => {
  const instance = findApiMatches(CATALOG, "documentsManager");
  assert.deepStrictEqual(instance.map(p => p.slug), ["documentsmanager-49068070d10f", "documentsmanager-f746b3a48442"]);
  const cls = findApiMatches(CATALOG, "DocumentsManager");
  assert.strictEqual(cls[0].slug, "documentsmanager-f746b3a48442");
});

test("findApiMatches is case-insensitive when no exact-case match exists", () => {
  assert.strictEqual(findApiMatches(CATALOG, "CREATEICONWIDGET")[0].slug, "createiconwidget-1234");
});

test("findApiMatches does not match substrings", () => {
  const matches = findApiMatches(CATALOG, "DocumentsManager");
  assert.ok(!matches.some(p => p.title === "initialDocumentsManager"));
  assert.deepStrictEqual(findApiMatches(CATALOG, "Widget"), []);
});

test("findApiMatches ranks API pages above guides among case-insensitive matches", () => {
  assert.strictEqual(findApiMatches(CATALOG, "TABLES")[0].slug, "tables-api-9abc");
  assert.strictEqual(findApiMatches(CATALOG, "Tables")[0].slug, "tables-guide-5678");
});

test("findApiMatches resolves member access to the owner's page", () => {
  assert.strictEqual(findApiMatches(CATALOG, "documentsManager.getNodeById()")[0].slug, "documentsmanager-49068070d10f");
  assert.deepStrictEqual(findApiMatches(CATALOG, "nothing.here"), []);
  assert.deepStrictEqual(findApiMatches(CATALOG, "   "), []);
});

test("formatLookupResult returns content, listing same-named alternatives", () => {
  const [match, ...alternatives] = findApiMatches(CATALOG, "documentsManager");
  const text = formatLookupResult("documentsManager", { found: true, match, content: "# body", alternatives, suggestions: [] });
  assert.match(text, /^# body/);
  assert.match(text, /Other pages with this name:\n- documentsmanager-f746b3a48442 — Classes > API > DocumentsManager/);
  assert.strictEqual(formatLookupResult("x", { found: true, match, content: "# body", alternatives: [], suggestions: [] }), "# body");
});

test("formatLookupResult lists search suggestions when nothing matched", () => {
  const text = formatLookupResult("registerWidget", {
    found: false, alternatives: [],
    suggestions: [{ title: "Create a widget", slug: "create-a-widget-1c568bad64a4", url: "", description: "" }],
  });
  assert.match(text, /No API page named "registerWidget"\./);
  assert.match(text, /- Create a widget \(slug: create-a-widget-1c568bad64a4\)/);
  assert.strictEqual(formatLookupResult("x", { found: false, alternatives: [], suggestions: [] }), 'No API page named "x".');
});

test("lookup_api rejects an empty name without touching the network", async () => {
  const { body } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "lookup_api", arguments: { name: " " } } });
  assert.strictEqual(body.result.isError, true);
  assert.match(body.result.content[0].text, /name must be a non-empty string/);
});

test("serverInfo advertises icons with HTTPS sources", async () => {
  const { body } = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
  const { icons } = body.result.serverInfo;
  assert.ok(icons.length > 0);
  for (const icon of icons) assert.match(icon.src, /^https:\/\//);
  assert.ok(icons.some((i) => i.mimeType === "image/png"));
});
