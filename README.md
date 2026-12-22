# Branch Vault

Sync your Obsidian notes and attachments with a GitHub branch from macOS or iPhone. Each device connects directly to GitHub, so your Mac can be off while your iPhone syncs.

**Requires Obsidian 1.11.4 or newer and an existing branch on GitHub.com.** You can run Branch Vault on iPhone only and keep your current Git client on Mac. Point both at the same repository, branch, and vault folder. Use one sync tool per local vault.

## 1. Install the plugin

**Mac** — Download `main.js` and `manifest.json` from the [GitHub releases](https://github.com/careock/branch-vault/releases) or use the files from the plugin ZIP. Put both in `.obsidian/plugins/branch-vault/` inside your vault. Reopen Obsidian and enable **Branch Vault** under **Settings → Community plugins**.

**iPhone** — Place the same two files in `.obsidian/plugins/branch-vault/` inside a local iPhone vault, then reopen Obsidian and enable the plugin under **Community plugins**. If the vault already uses Obsidian Sync, you can transfer the plugin from Mac by enabling community-plugin syncing under **Sync → Vault configuration sync** on both devices. Once the plugin appears on iPhone, disconnect that local vault from Obsidian Sync before running Branch Vault. See [Obsidian’s configuration sync guide](https://obsidian.md/help/sync/settings).

## 2. Create a GitHub token

Start with a private test repository and a test vault. The branch must already have at least one commit and allow direct updates.

1. Open [New fine-grained personal access token](https://github.com/settings/personal-access-tokens/new).
2. Under **Resource owner**, choose the account or organization that owns the repository.
3. Under **Repository access**, choose **Only select repositories** and select your vault repository.
4. Under **Repository permissions**, set **Contents** to **Read and write**.
5. Generate and copy the token. In Obsidian, open **Settings → Branch Vault → GitHub token**, create a secret with the token as its value, and select that secret.

## 3. Connect your vault and test sync

| Branch Vault setting | What to enter |
| --- | --- |
| **GitHub repository** | The repository in `owner/repo` format, such as `octocat/obsidian-notes` |
| **Branch** | The exact name of the existing branch, such as `main` |
| **Repository folder** | A path such as `notes` if the vault lives in a subfolder. Leave blank for the repository root. |
| **GitHub token** | The Obsidian secret you selected in step 2 |

Add a test note to GitHub, then tap **Sync now** and confirm the note appears in Obsidian. Edit it in Obsidian, sync again, and confirm the edit appears in a GitHub commit. Once manual sync works, you can enable **Automatic sync**. On iPhone, it runs while Obsidian is active.

Before connecting an existing vault, back up both copies. The first sync downloads GitHub-only files, uploads vault-only files, and flags files that differ at the same path. A blank **Repository folder** includes supported files at the root, including files such as `README.md`.

## Sync with one shortcut

Press **Cmd+Shift+G** on Mac or **Ctrl+Shift+G** on Windows/Linux to run **Branch Vault: Sync now**. It checks GitHub for changes, pulls incoming files, and pushes local changes in one run, using the same sync logic as the timer. To change the shortcut, search for **Branch Vault: Sync now** under **Settings → Hotkeys**.

## Conflicts and deletions

Open **Review sync issues** to see conflicts. Compare the two versions before choosing **Keep vault** or **Keep GitHub**. Branch Vault rechecks both versions before applying your choice.

**Sync deletions** is off by default. When enabled, a deletion can propagate once the device has recorded a shared version. Incoming deletions go to Obsidian’s trash. A rename is treated as an addition and a deletion, so the old path can remain when deletion sync is off.

## Troubleshooting

| What you see | What to check |
| --- | --- |
| **GitHub could not find the repository, branch, or object** | Confirm the repository and branch on GitHub. For a private repo, GitHub can also return 404 when the token lacks access. Check the token’s resource owner and selected repository, then confirm Branch Vault is using the matching secret. |
| **GitHub denied access** | Check token expiry, **Contents → Read and write**, any organization approval, and rules that restrict direct updates to the branch. |
| **GitHub reported a conflict** | Give an empty repository an initial commit. If another device just pushed, retry sync. |

## File scope and privacy

Branch Vault syncs visible files in the selected folder, including binary attachments up to 20 MiB per file. It skips dotfiles and hidden directories such as `.obsidian` and `.git`, along with symlinks and submodules. It does not apply `.gitignore`, Git attributes, or Git LFS. It stops on incomplete GitHub trees and updates the branch without force-pushing.

The plugin sends the token, file paths, and file contents in scope directly to `api.github.com`. It keeps the token in Obsidian’s local secret store between requests and has no separate backend or telemetry.

## Development

Run `node --test test-sync.cjs` from the plugin source directory. The integration suite uses two simulated vaults and a mock GitHub API. Use the test above to verify a live installation.

MIT. See [LICENSE](LICENSE).
