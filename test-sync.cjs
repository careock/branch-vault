const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { runInThisContext } = require("node:vm");
const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");

const source = readFileSync(path.join(__dirname, "main.js"), "utf8");
const init = runInThisContext("(function(require,module){" + source + "\n})");
const sha = bytes => createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");
const buffer = value => new Uint8Array(Buffer.from(value)).buffer;

function fixture(entries = {}) {
  let head = "head-0";
  let tree = "tree-0";
  let serial = 0;
  let truncated = false;
  let rejectPush = false;
  const blobs = new Map();
  const trees = new Map([[tree, new Map()]]);
  const commits = new Map([[head, tree]]);
  function add(value) {
    const bytes = Buffer.from(value);
    const id = sha(bytes);
    blobs.set(id, bytes);
    return id;
  }
  for (const [path, value] of Object.entries(entries)) trees.get(tree).set(path, add(value));
  const remote = file => blobs.get(trees.get(tree).get(file));
  function put(file, value) {
    const files = new Map(trees.get(tree));
    if (value === null) files.delete(file);
    else files.set(file, add(value));
    tree = "tree-" + ++serial;
    head = "head-" + serial;
    trees.set(tree, files);
    commits.set(head, tree);
  }

  async function requestUrl(request) {
    assert.equal(request.headers.Authorization, "Bearer fixture-token");
    const route = new URL(request.url).pathname.replace("/repos/owner/repo/git", "");
    const data = request.body && JSON.parse(request.body);
    const ok = json => ({ status: 200, json, headers: {} });
    if (route === "/ref/heads/main") return ok({ object: { sha: head } });
    if (route === "/commits" && data) {
      assert.deepEqual(data.parents, [head]);
      const id = "head-" + ++serial;
      commits.set(id, data.tree);
      return ok({ sha: id });
    }
    if (route.startsWith("/commits/")) return ok({ tree: { sha: commits.get(route.split("/").pop()) } });
    if (route === "/trees" && data) {
      const files = new Map(trees.get(data.base_tree));
      for (const entry of data.tree) {
        if (entry.sha === null) files.delete(entry.path);
        else files.set(entry.path, entry.sha);
      }
      const id = "tree-" + ++serial;
      trees.set(id, files);
      return ok({ sha: id });
    }
    if (route.startsWith("/trees/")) return ok({ truncated, tree: [...trees.get(route.split("/").pop())]
      .map(([path, sha]) => ({ path, sha, type: "blob", mode: "100644", size: blobs.get(sha).length })) });
    if (route === "/blobs" && data) return ok({ sha: add(Buffer.from(data.content, "base64")) });
    if (route.startsWith("/blobs/")) {
      const bytes = blobs.get(route.split("/").pop());
      return ok({ encoding: "base64", size: bytes.length, content: bytes.toString("base64") });
    }
    if (route === "/refs/heads/main") {
      assert.equal(data.force, false);
      if (rejectPush) return { status: 409, headers: {} };
      head = data.sha;
      tree = commits.get(head);
      return ok({ object: { sha: head } });
    }
    assert.fail(route);
  }

  let message;
  const compiled = {};
  init(() => ({ Plugin: class {}, PluginSettingTab: class {}, Modal: class {},
    Notice: class { constructor(value) { message = value; } }, requestUrl }), compiled);
  function device(initial = {}, folder = "") {
    const plugin = new compiled.exports();
    const files = new Map();
    const state = new Map();
    const write = (path, value) => files.set(path, { path, bytes: buffer(value), stat: { size: Buffer.from(value).length } });
    for (const [path, value] of Object.entries(initial)) write(path, value);
    plugin.app = {
      vault: {
        getAllLoadedFiles: () => [...files.values()],
        getAbstractFileByPath: path => files.get(path),
        readBinary: async file => file.bytes,
        modifyBinary: async (file, bytes) => write(file.path, Buffer.from(bytes)),
        createBinary: async (path, bytes) => write(path, Buffer.from(bytes)),
        createFolder: async path => files.set(path, { path }),
        trash: async file => files.delete(file.path)
      },
      secretStorage: { getSecret: () => "fixture-token" },
      loadLocalStorage: key => state.get(key),
      saveLocalStorage: (key, value) => state.set(key, structuredClone(value))
    };
    plugin.settings = { repository: "owner/repo", branch: "main", folder, secret: "token", deletions: false };
    return {
      plugin, write,
      read: path => files.get(path)?.bytes && Buffer.from(files.get(path).bytes),
      remove: path => files.delete(path),
      sync: async options => {
        await plugin.run(options);
        return message;
      }
    };
  }
  return { device, remote, put, truncate: () => { truncated = true; }, reject: value => { rejectPush = value; } };
}

test("two devices sync binary files, independent edits and scoped paths", async () => {
  const repo = fixture({ "outside": "unchanged", "vault/note.md": "one" });
  const image = Buffer.from([0, 133, 252, 255]);
  const mac = repo.device({ "img/photo.png": image, ".obsidian/private": "secret" }, "vault");
  const phone = repo.device({}, "vault");
  assert.match(await mac.sync(), /1 pulled, 1 pushed/);
  assert.match(await phone.sync(), /2 pulled, 0 pushed/);
  assert.deepEqual(phone.read("img/photo.png"), image);
  phone.write("note.md", "from phone");
  mac.write("mac.md", "from mac");
  await phone.sync();
  await mac.sync();
  await phone.sync();
  assert.equal(mac.read("note.md").toString(), "from phone");
  assert.equal(phone.read("mac.md").toString(), "from mac");
  assert.equal(repo.remote("outside").toString(), "unchanged");
  assert.equal(repo.remote("vault/.obsidian/private"), undefined);
});

test("divergent edits survive until a fresh explicit resolution", async () => {
  const repo = fixture({ "note.md": "initial" });
  const phone = repo.device();
  await phone.sync();
  phone.write("note.md", "local");
  repo.put("note.md", "remote");
  assert.match(await phone.sync(), /1 to review/);
  const old = phone.plugin.issues[0];
  repo.put("note.md", "new remote");
  assert.match(await phone.sync({ resolution: { ...old, side: "GitHub" } }), /conflict changed/);
  assert.equal(phone.read("note.md").toString(), "local");
  assert.match(await phone.sync({ resolution: { ...phone.plugin.issues[0], side: "vault" } }), /1 pushed, 0 to review/);
  assert.equal(repo.remote("note.md").toString(), "local");
});

test("deletions are opt-in and propagate in both directions after a baseline", async () => {
  const repo = fixture({ "local.md": "one", "remote.md": "two" });
  const mac = repo.device();
  await mac.sync();
  mac.remove("local.md");
  repo.put("remote.md", null);
  assert.match(await mac.sync(), /2 to review/);
  assert.equal(mac.read("remote.md").toString(), "two");
  assert.equal(repo.remote("local.md").toString(), "one");
  mac.plugin.settings.deletions = true;
  assert.match(await mac.sync(), /1 pulled, 1 pushed/);
  assert.equal(mac.read("remote.md"), undefined);
  assert.equal(repo.remote("local.md"), undefined);
});

test("failed branch update can retry and a partial tree cannot cause deletion", async () => {
  const repo = fixture({ "remote.md": "existing" });
  const mac = repo.device({ "local.md": "local" });
  repo.reject(true);
  assert.match(await mac.sync(), /reported a conflict/);
  assert.equal(repo.remote("local.md"), undefined);
  assert.equal(mac.read("remote.md").toString(), "existing");
  repo.reject(false);
  assert.match(await mac.sync(), /0 pulled, 1 pushed/);
  mac.plugin.settings.deletions = true;
  repo.put("remote.md", null);
  repo.truncate();
  assert.match(await mac.sync(), /partial tree/);
  assert.equal(mac.read("remote.md").toString(), "existing");
});

test("case-colliding paths remain untouched", async () => {
  const repo = fixture({ "notes/Remote.md": "remote" });
  const mac = repo.device({ "Notes/Local.md": "local" });
  assert.match(await mac.sync(), /2 to review/);
  assert.equal(repo.remote("Notes/Local.md"), undefined);
  assert.equal(mac.read("notes/Remote.md"), undefined);
});
