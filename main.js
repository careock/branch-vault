"use strict";

const { Plugin, PluginSettingTab, Setting, SecretComponent, Notice, Modal, requestUrl } = require("obsidian");

const LIMIT = 20 * 1024 * 1024;
const DEFAULTS = { repository: "", branch: "main", folder: "", secret: "", minutes: 0, deletions: false };
const encodePath = path => path.split("/").map(encodeURIComponent).join("/");
const pathKey = path => path.normalize("NFC").toLowerCase();
const included = path => path.split("/").every(part =>
  part && !part.startsWith(".") && !/[\\:*?"<>|\u0000-\u001f]/u.test(part) &&
  !/[. ]$/u.test(part) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part) &&
  !/^(?:git~\d+|desktop\.ini|thumbs\.db)$/iu.test(part));

async function blobId(buffer) {
  const header = new TextEncoder().encode("blob " + buffer.byteLength + "\0");
  const input = new Uint8Array(header.length + buffer.byteLength);
  input.set(header);
  input.set(new Uint8Array(buffer), header.length);
  const digest = await crypto.subtle.digest("SHA-1", input);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const pieces = [];
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + 16384)));
  }
  return btoa(pieces.join(""));
}

function classify(base, local, remote) {
  if (local === remote) return "same";
  if (local === base) return "pull";
  if (remote === base) return "push";
  return "conflict";
}

class GitHub {
  constructor(settings, token) {
    this.url = "https://api.github.com/repos/" + settings.repository;
    this.ref = "heads/" + encodePath(settings.branch);
    this.token = token;
  }

  async call(path, method = "GET", data) {
    let response;
    try {
      response = await requestUrl({
        url: this.url + path,
        method,
        throw: false,
        headers: {
          Authorization: "Bearer " + this.token,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28"
        },
        ...(data === undefined ? {} : { contentType: "application/json", body: JSON.stringify(data) })
      });
    } catch {
      throw new Error("Could not reach GitHub. Check your connection and retry.");
    }
    if (response.status < 200 || response.status >= 300) {
      const rateLimited = response.headers["x-ratelimit-remaining"] === "0" || response.status === 429;
      if (rateLimited) throw new Error("GitHub rate limit reached. Retry later.");
      if (response.status === 404) throw new Error("GitHub could not find the repository, branch, or object. Check the branch and token access.");
      if ([401, 403].includes(response.status)) throw new Error("GitHub denied access. Check token expiry, repository permissions and branch rules.");
      if (response.status === 409) throw new Error("GitHub reported a conflict. An empty repository needs an initial commit. If the branch just moved, retry.");
      throw new Error("GitHub returned HTTP " + response.status + " for " + method + " " + path + ".");
    }
    return response.json;
  }

  async head() {
    return (await this.call("/git/ref/" + this.ref)).object.sha;
  }

  async snapshot() {
    const head = await this.head();
    const commit = await this.call("/git/commits/" + head);
    const tree = commit.tree.sha;
    const result = await this.call("/git/trees/" + tree + "?recursive=1");
    if (result.truncated) throw new Error("GitHub returned a partial tree. Sync stopped to protect the vault.");
    return { head, tree, entries: result.tree };
  }

  async read(id) {
    const blob = await this.call("/git/blobs/" + id);
    if (blob.encoding !== "base64" || blob.size > LIMIT) throw new Error("Unsupported GitHub blob.");
    const buffer = Uint8Array.from(atob(blob.content), character => character.charCodeAt(0)).buffer;
    if (await blobId(buffer) !== id) throw new Error("GitHub blob content did not match its ID.");
    return buffer;
  }

  async push(snapshot, changes) {
    if (await this.head() !== snapshot.head) throw new Error("The GitHub branch changed during sync. Retry.");
    const tree = await this.call("/git/trees", "POST", { base_tree: snapshot.tree, tree: changes });
    const commit = await this.call("/git/commits", "POST", {
      message: "Sync Obsidian vault",
      tree: tree.sha,
      parents: [snapshot.head]
    });
    if (await this.head() !== snapshot.head) throw new Error("The GitHub branch changed during sync. Retry.");
    await this.call("/git/refs/" + this.ref, "PATCH", { sha: commit.sha, force: false });
  }
}

class Review extends Modal {
  constructor(app, title, rows, choose) {
    super(app);
    this.heading = title;
    this.rows = rows;
    this.choose = choose;
  }

  onOpen() {
    this.titleEl.setText(this.heading);
    if (!this.rows.length) this.contentEl.createEl("p", { text: "No issues to review. Run Sync now to refresh this list." });
    for (const row of this.rows) {
      const setting = new Setting(this.contentEl).setName(row.path).setDesc(row.reason);
      if (!row.conflict) continue;
      for (const side of ["vault", "GitHub"]) {
        const exists = side === "vault" ? row.local : row.remote;
        setting.addButton(button => button
          .setButtonText(exists ? "Keep " + side : "Use " + side + " deletion")
          .onClick(() => {
            this.close();
            this.choose(row, side);
          }));
      }
    }
  }

  onClose() {
    this.contentEl.empty();
  }
}

class BranchVault extends Plugin {
  async onload() {
    this.settings = { ...DEFAULTS, ...await this.loadData() };
    this.issues = [];
    this.lastRun = 0;
    this.saveQueue = Promise.resolve();
    this.addSettingTab(new Settings(this.app, this));
    this.addRibbonIcon("refresh-cw", "Branch Vault: Sync now", () => this.run());
    this.addCommand({
      id: "sync-now",
      name: "Sync now",
      hotkeys: [{ modifiers: ["Mod", "Shift"], key: "G" }],
      callback: () => this.run()
    });
    this.addCommand({ id: "review", name: "Review sync issues", callback: () => this.review() });
    this.app.workspace.onLayoutReady(() => {
      if (this.closed) return;
      this.registerInterval(window.setInterval(() => {
        const period = Number(this.settings.minutes) * 60000;
        if (!document.hidden && period >= 60000 && Date.now() - this.lastRun >= period) this.run({ automatic: true });
      }, 15000));
    });
  }

  onunload() {
    this.closed = true;
  }

  update(key, value) {
    this.settings[key] = value;
    if (key !== "minutes" && key !== "deletions") this.issues = [];
    const settings = { ...this.settings };
    this.saveQueue = this.saveQueue.catch(() => {}).then(() => this.saveData(settings));
    return this.saveQueue;
  }

  configuration(settings) {
    const repository = settings.repository.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/i, "").toLowerCase();
    const branch = settings.branch.trim();
    const folder = settings.folder.trim().replace(/\/$/, "");
    const branchParts = branch.split("/");
    if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) ||
        repository.split("/").some(part => part === "." || part === "..")) {
      throw new Error("Enter a GitHub repository as owner/repo or a github.com URL.");
    }
    if (!branch || branch === "@" || branch.startsWith("-") || branch.endsWith(".") ||
        /[\s\u0000-\u001f\u007f~^:?*\[\\]/u.test(branch) || branch.includes("..") || branch.includes("@{") ||
        branchParts.some(part => !part || part.startsWith(".") || part.endsWith(".lock"))) {
      throw new Error("Enter an existing Git branch, such as main.");
    }
    if (folder && !included(folder)) throw new Error("Enter a visible, repository-relative folder.");
    return { ...settings, repository, branch, folder };
  }

  review() {
    new Review(this.app, "Branch Vault sync issues", this.issues, (row, side) => {
      new ModalConfirmation(this.app, row, side, () => this.run({ resolution: { ...row, side } })).open();
    }).open();
  }

  async run(options = {}) {
    if (this.running || this.closed) return;
    this.running = true;
    this.lastRun = Date.now();
    try {
      const config = this.configuration(this.settings);
      const token = config.secret && this.app.secretStorage.getSecret(config.secret);
      if (!token) throw new Error("Select a GitHub token in Branch Vault settings on this device.");
      const key = "branch-vault:" + JSON.stringify([config.repository, config.branch, config.folder]);
      const previous = this.app.loadLocalStorage(key);
      if (options.automatic && !previous?.ready) return;
      if (options.resolution && options.resolution.key !== key) throw new Error("The sync destination changed. Run Sync now.");
      if (!options.automatic) new Notice("Branch Vault: syncing…");
      const result = await this.sync(new GitHub(config, token.trim()), config, key, previous, options.resolution);
      if (!options.automatic || result.pulled || result.pushed || this.issues.length) {
        new Notice("Branch Vault: " + result.pulled + " pulled, " + result.pushed + " pushed, " + this.issues.length + " to review.");
      }
    } catch (error) {
      new Notice("Branch Vault: " + error.message, 9000);
    } finally {
      this.running = false;
    }
  }

  async sync(api, config, key, previous, resolution) {
    const snapshot = await api.snapshot();
    const prefix = config.folder ? config.folder + "/" : "";
    const base = new Map(previous?.entries ?? []);
    const remote = new Map();
    const local = new Map();
    const blocked = new Map();
    const issues = new Map();
    const spellings = new Map();
    const addPath = path => {
      let parent = "";
      for (const part of path.split("/")) {
        parent = parent ? parent + "/" + part : part;
        const key = pathKey(parent);
        const existing = spellings.get(key);
        if (existing && existing !== parent) blocked.set(key, "Case or Unicode spelling differs between paths.");
        spellings.set(key, parent);
      }
    };
    for (const entry of snapshot.entries) {
      if (config.folder && pathKey(entry.path) === pathKey(config.folder) &&
          (entry.path !== config.folder || entry.type !== "tree")) {
        throw new Error("The GitHub sync folder has a spelling mismatch or is occupied by a file.");
      }
      if (!entry.path.startsWith(prefix)) continue;
      const path = entry.path.slice(prefix.length);
      if (!included(path)) continue;
      addPath(path);
      remote.set(path, entry);
      if (entry.type === "tree") continue;
      if (entry.type !== "blob" || !["100644", "100755"].includes(entry.mode) || entry.size > LIMIT) {
        blocked.set(pathKey(path), "Unsupported Git entry or file larger than 20 MiB.");
      }
    }
    for (const file of this.app.vault.getAllLoadedFiles()) {
      if (!included(file.path)) continue;
      addPath(file.path);
      if ("stat" in file) {
        if (file.stat.size > LIMIT) blocked.set(pathKey(file.path), "Local file is larger than 20 MiB.");
        local.set(file.path, file);
      }
    }
    const actions = [];
    let approved = false;
    this.issues = [];
    for (const path of new Set([...local.keys(), ...remote.keys(), ...base.keys()])) {
      const entry = remote.get(path);
      const file = local.get(path);
      const localItem = this.app.vault.getAbstractFileByPath(path);
      const paths = path.split("/").map((_, index, parts) => parts.slice(0, index + 1).join("/"));
      const obstacle = paths.map(item => blocked.get(pathKey(item))).find(Boolean);
      const folderCollision = (entry?.type === "tree" && file) ||
        (entry && entry.type !== "tree" && localItem && !file) ||
        paths.slice(0, -1).some(parent => local.has(parent) || (remote.has(parent) && remote.get(parent).type !== "tree"));
      if (obstacle || folderCollision) {
        issues.set(path, { path, reason: obstacle || "A file and a folder share this path." });
        continue;
      }
      if (entry?.type === "tree") continue;
      const left = file ? await blobId(await this.app.vault.readBinary(file)) : null;
      const right = entry?.sha ?? null;
      let action = classify(base.get(path) ?? null, left, right);
      const chosen = resolution?.path === path && action === "conflict" &&
        resolution.local === left && resolution.remote === right;
      if (chosen) {
        approved = true;
        action = resolution.side === "vault" ? "push" : "pull";
      }
      if (action === "same") {
        if (left) base.set(path, left);
        else base.delete(path);
      } else if (action === "conflict") {
        issues.set(path, { key, path, local: left, remote: right, conflict: true,
          reason: "Both sides differ from the last shared version. Choose which version to keep." });
      } else if (!(action === "push" ? left : right) && !config.deletions && !chosen) {
        issues.set(path, { path, reason: "Deletion is pending. Enable deletion sync to apply it." });
      } else {
        actions.push({ path, action, left, right, mode: entry?.mode ?? "100644" });
      }
    }
    this.issues = [...issues.values()];
    if (resolution && !approved) throw new Error("This conflict changed since review. Open the refreshed issues list.");
    const save = ready => this.app.saveLocalStorage(key, { ready, entries: [...base] });
    const ready = Boolean(previous?.ready);
    const checkpoint = (path, sha) => {
      if (sha) base.set(path, sha);
      else base.delete(path);
      save(ready);
    };
    const ensureOpen = () => {
      if (this.closed) throw new Error("Plugin was disabled during sync.");
    };
    let pulled = 0;
    const pushes = [];
    const changes = [];
    for (const item of actions) {
      const { path, action, left, right, mode } = item;
      ensureOpen();
      if (resolution && path !== resolution.path) continue;
      const download = action === "pull" && right ? await api.read(right) : null;
      const current = this.app.vault.getAbstractFileByPath(path);
      const bytes = current && "stat" in current && current.stat.size <= LIMIT
        ? await this.app.vault.readBinary(current) : null;
      if ((current && !bytes) || (bytes ? await blobId(bytes) : null) !== left) {
        issues.set(path, { path, reason: "Changed during sync. Run Sync now again." });
        continue;
      }
      ensureOpen();
      if (action === "pull") {
        if (!download) {
          await this.app.vault.trash(current, false);
        } else if (current) {
          await this.app.vault.modifyBinary(current, download);
        } else {
          await this.create(path, download);
        }
        checkpoint(path, right);
        pulled++;
      } else {
        if (bytes) {
          const blob = await api.call("/git/blobs", "POST", { encoding: "base64", content: toBase64(bytes) });
          if (blob.sha !== left) throw new Error("GitHub returned an unexpected uploaded blob ID.");
        }
        changes.push({ path: prefix + path, mode, type: "blob", sha: left });
        pushes.push(item);
      }
    }
    this.issues = [...issues.values()];
    if (changes.length) {
      ensureOpen();
      await api.push(snapshot, changes);
      for (const item of pushes) checkpoint(item.path, item.left);
    }
    save(true);
    return { pulled, pushed: pushes.length };
  }

  async create(path, bytes) {
    const segments = path.split("/").slice(0, -1);
    let prefix = "";
    for (const segment of segments) {
      prefix = prefix ? prefix + "/" + segment : segment;
      if (!this.app.vault.getAbstractFileByPath(prefix)) await this.app.vault.createFolder(prefix);
    }
    await this.app.vault.createBinary(path, bytes);
  }
}

class ModalConfirmation extends Modal {
  constructor(app, row, side, apply) {
    super(app);
    this.row = row;
    this.side = side;
    this.apply = apply;
  }

  onOpen() {
    this.titleEl.setText("Resolve sync conflict");
    this.contentEl.createEl("p", { text: "Use the " + this.side + " state for “" + this.row.path + "” on both sides?" });
    new Setting(this.contentEl)
      .addButton(button => button.setButtonText("Cancel").onClick(() => this.close()))
      .addButton(button => button.setButtonText("Apply").setCta().onClick(() => {
        this.close();
        this.apply();
      }));
  }
}

class Settings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl, plugin } = this;
    containerEl.empty();
    for (const [key, name, description] of [
      ["repository", "GitHub repository", "An initialized github.com repository, as owner/repo or a URL."],
      ["branch", "Branch", "An existing branch the token can write to."],
      ["folder", "Repository folder", "Optional. Vault paths are relative to this folder in the repository."]
    ]) {
      new Setting(containerEl).setName(name).setDesc(description).addText(text => text
        .setValue(plugin.settings[key]).onChange(value => plugin.update(key, value)));
    }
    new Setting(containerEl).setName("GitHub token")
      .setDesc("Select an Obsidian secret containing a repository-scoped GitHub token with Contents read/write.")
      .addComponent(element => new SecretComponent(this.app, element)
        .setValue(plugin.settings.secret).onChange(value => plugin.update("secret", value)));
    new Setting(containerEl).setName("Automatic sync")
      .setDesc("Runs while Obsidian is active, after the first manual sync.")
      .addDropdown(dropdown => dropdown.addOptions({ 0: "Off", 1: "Every minute", 5: "Every 5 minutes", 15: "Every 15 minutes" })
        .setValue(String(plugin.settings.minutes)).onChange(value => plugin.update("minutes", Number(value))));
    new Setting(containerEl).setName("Sync deletions")
      .setDesc("Propagate deletions after a version has been shared. Local deletions from GitHub go to Obsidian trash.")
      .addToggle(toggle => toggle.setValue(plugin.settings.deletions).onChange(value => plugin.update("deletions", value)));
    new Setting(containerEl).addButton(button => button.setButtonText("Sync now").setCta().onClick(() => plugin.run()))
      .addButton(button => button.setButtonText("Review sync issues").onClick(() => plugin.review()));
  }
}

module.exports = BranchVault;
