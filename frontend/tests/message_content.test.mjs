import assert from "node:assert/strict";
import test from "node:test";
import { api, details, excerpt, messageBody, messageHTML, uploadAttachment } from "../services/raven.mjs";

test("channel summaries accept objects and JSON but tolerate missing or malformed data", () => {
  const row = { content: "  hello  " };
  assert.equal(details(row), row);
  assert.deepEqual(details(JSON.stringify(row)), row);
  for (const input of [undefined, null, "null", "{broken"]) assert.deepEqual(details(input), {});
  assert.equal(excerpt(row), "hello");
  assert.equal(excerpt({ message_type: "File" }), "File");
  assert.equal(excerpt({ message_type: "Text", content: "   " }), "");
  assert.equal(excerpt({}), "");
});

test("composer escapes markup inside and outside formatting", () => {
  const html = messageHTML("**A&B** *<i>*\n~~old~~ `<img>` <script>", new Map());
  assert.equal(html, "<p><strong>A&amp;B</strong> <em>&lt;i&gt;</em><br>" +
    "<s>old</s> <code>&lt;img&gt;</code> &lt;script&gt;</p>");
});

test("only directory matches become mentions and attributes cannot break out", () => {
  const people = new Map([["alex", { name: 'a"b', full_name: "O'Neil & <A>" }]]);
  assert.equal(messageHTML("@alex @unknown", people),
    '<p><span class="mention" data-type="userMention" data-id="a&quot;b" ' +
    'data-label="O&#39;Neil &amp; &lt;A&gt;">@O&#39;Neil &amp; &lt;A&gt;</span> @unknown</p>');
  assert.match(messageHTML("@bob", new Map([["bob", { name: "bob" }]])), />@bob<\/span>/);
});

function mockUpload(t, response) {
  globalThis.frappe = { csrf_token: "test" };
  t.after(() => { delete globalThis.frappe; });
  return t.mock.method(globalThis, "fetch", async () => response);
}

test("upload sends a private multipart file and returns only attachment fields", async (t) => {
  const file = new File(["sample"], "sample.txt");
  const result = { file_url: "/private/files/sample.txt", file_size: 6 };
  const fetch = mockUpload(t, Response.json({ message: { ...result, owner: "test" } }));
  assert.deepEqual(await uploadAttachment(file), result);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/api/method/upload_file");
  assert.equal(options.method, "POST");
  assert.deepEqual(options.headers, { "X-Frappe-CSRF-Token": "test" });
  assert.equal(options.body.get("is_private"), "1");
  assert.equal(options.body.get("file").name, file.name);
  assert.equal(await options.body.get("file").text(), "sample");
});

test("denied upload never falls back to a public upload", async (t) => {
  const fetch = mockUpload(t, new Response(null, { status: 403 }));
  await assert.rejects(uploadAttachment(new File([], "denied.txt")), /upload_file/);
  assert.equal(fetch.mock.callCount(), 1);
});

test("rendering a parsed message copies safe nodes without carrying over untrusted attributes", (t) => {
  // Supply an already parsed DOM tree. This isolates the renderer from the HTML parser.
  const element = (tagName, ...childNodes) => ({
    nodeType: 1, tagName, childNodes, dataset: {}, onclick: "untrusted",
  });
  const text = (textContent) => ({ nodeType: 3, textContent });
  const mention = element("SPAN", text("@Alex"));
  mention.dataset.type = "userMention";
  const tree = element("P", text("hello "), mention,
    element("SCRIPT", text("unsafe")), element("A", element("B", text("link"))),
    { nodeType: 8, textContent: "comment" });
  const output = (tag) => ({
    tag, children: [],
    append(child) { this.children.push(child); },
  });
  globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 };
  globalThis.document = {
    createElement: (tag) => tag === "template" ? { content: { childNodes: [tree] } } : output(tag),
    createTextNode: (value) => value,
    createDocumentFragment: () => output("fragment"),
  };
  t.after(() => { delete globalThis.document; delete globalThis.Node; });
  const fragment = messageBody("<p>fixture</p>");
  const [paragraph] = fragment.children;
  assert.equal(paragraph.tag, "p");
  assert.equal(paragraph.onclick, undefined);
  const [greeting, user, bold] = paragraph.children;
  assert.equal(paragraph.children.length, 3);
  assert.equal(greeting, "hello ");
  assert.equal(user.className, "rdc-mention");
  assert.equal(user.onclick, undefined);
  assert.deepEqual(user.children, ["@Alex"]);
  assert.equal(bold.tag, "b");
  assert.deepEqual(bold.children, ["link"]);
});

test("read requests encode the whole query and do not send write credentials", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => Response.json({ message: ["hit"] }));
  const query = "design & review? #1";
  assert.deepEqual(await api("search", { query }), ["hit"]);
  const [url, options] = fetch.mock.calls[0].arguments;
  const parsed = new URL(url, "https://example.test");
  assert.equal(parsed.pathname, "/api/method/raven.api.search");
  assert.deepEqual([...parsed.searchParams], [["query", query]]);
  const { signal, ...request } = options;
  assert.ok(signal instanceof AbortSignal);
  assert.deepEqual(request, {});
  await api("list");
  assert.equal(fetch.mock.callCount(), 2);
});
