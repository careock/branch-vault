# Branch Vault

One plugin for two-way synchronization between a local Obsidian vault and an existing branch on github.com. Install it on macOS and iOS. Each device connects directly to GitHub over HTTPS, so the Mac can be off when the iPhone syncs. Requires Obsidian 1.11.4 or newer.

## Network and account requirements

Branch Vault requires a GitHub account and a repository-scoped GitHub token. The plugin sends the token, vault paths and file content in the configured sync scope to `https://api.github.com` to read and update the selected branch. The token stays in Obsidian's local secret store between requests. Branch Vault has no telemetry, ads, or additional backend.

## Before switching

1. Keep a copy of the Mac vault and any iPhone notes that never reached GitHub. Start with a test vault and test branch to verify your installation.
2. Disable both existing Git sync plugins on both devices. Pause or disconnect Obsidian Sync for the same vault before running Branch Vault. Use a local vault outside iCloud Drive or other file-sync folders.
3. Identify the existing GitHub branch and folder holding the notes. Use an initialized repository and a branch that allows direct commits. GitHub.com is the supported provider. Use a private repository if the notes are private.

## Install

**On the Mac:** Create `branch-vault` inside the vault's `.obsidian/plugins/` directory and copy the release's `main.js` and `manifest.json` into it. Reopen Obsidian and enable **Branch Vault** in **Settings → Community plugins**. Once Obsidian approves the listing, you can install it from the Community plugins browser on either device.

**On iOS:** The same folder must be in the local iPhone vault's `.obsidian/plugins/` directory. If you already have both devices connected to the same Obsidian Sync vault, you can stage the installation with Sync:

1. Install the folder on the Mac. Leave the two old sync plugins disabled and leave Branch Vault unconfigured during staging.
2. In Obsidian's **Settings → Sync → Vault configuration sync**, enable community-plugin syncing on both devices. Let Sync finish, then fully quit and reopen Obsidian on the iPhone. Check that Branch Vault appears in **Community plugins**.
3. Disconnect the remote Obsidian Sync vault on both devices before running Branch Vault. This leaves the local vault copies in place. If plugin syncing doesn't transfer the manual install, copy the folder into the local iPhone vault with a file manager that can write hidden paths. Confirm both files are in the plugin directory before enabling it.

Official documentation: [Obsidian configuration sync](https://obsidian.md/help/sync/settings).

## Connect both devices

1. In GitHub, create a [fine-grained personal access token](https://github.com/settings/personal-access-tokens/new) limited to your vault repository with **Repository permissions → Contents → Read and write**. The notice for a denied request may reflect organization approval or branch rules. Use a separate token per device if you want to revoke either device independently.
2. In **Settings → Branch Vault**, enter the same repository, branch and optional repository folder on both devices. Select or create a secret for the token on each device. Obsidian stores the token in its local secret store.
3. On the Mac, run **Branch Vault: Sync now**. Then run it on the iPhone. The first run imports remote-only files, uploads local-only files and flags differing files at the same path. A blank repository folder means every supported visible file at the repository root is in scope, including files like `README.md`. Set the folder if the repo also contains unrelated material.
4. Create a test note on the iPhone, sync, then confirm it arrives on the Mac. Edit it on the Mac and verify the change comes back to the phone. Once both directions work, optionally choose an automatic sync interval. iOS sync requires Obsidian to be open. Use the command palette or ribbon for an immediate sync.

## Conflicts and deletions

**Review sync issues** lists changes that need attention. Compare the local file with its version on GitHub before choosing **Keep vault** or **Keep GitHub**. A confirmation applies only that resolution, and the plugin rechecks both versions before applying it. If you edit both copies to identical content, the next sync records the shared version automatically. GitHub keeps prior committed versions. Save a separate local copy before choosing GitHub if you want to preserve an uncommitted edit.

Deletion sync is off by default. When enabled, proven deletions propagate after the file has a common version in the device's history. Incoming deletions go to the vault trash. Renames are a new path and a deletion, so the old path can remain when deletion sync is off. Folder/file and filename spelling collisions require manual cleanup.

GitHub receives visible files in scope, including non-Markdown notes and binary attachments up to 20 MiB. Dotfiles and dot-directories, including `.obsidian` and `.git`, are excluded. The plugin does not apply Git attributes, Git LFS, or ignore patterns. Git symlinks and submodules are skipped. The plugin exits on truncated GitHub trees and updates the branch without a force push.

## Verification

Run the offline integration suite with a recent Node.js release:

```sh
node --test test-sync.cjs
```

The suite simulates two independent vaults and the GitHub REST API. Actual Obsidian iOS and macOS installations and your live repository still need a device smoke test.

## License

MIT. See [LICENSE](LICENSE).
