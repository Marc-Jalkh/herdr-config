# Herdr + Files

A personal layout for the [Herdr app](https://herdr.dev): an iOS/Xcode-style window with a file tree, a Git panel and GitHub pull requests in the sidebar, a tinted frame that changes color per space, Xcode-like Open Quickly and Find in Project dialogs, a recent-tab switcher, and a Run/Stop toolbar for mobile projects.

## What you get

### Sidebar
- **Files**: a fast file tree with keyboard navigation, indent guides, file-type icons and Git status letters (M, A, D, ?, R, U). Files open in their own tab with syntax highlighting.
- **Git**: changes, staging, commit box and diffs (side by side) for the space's repo, plus a History graph tab.
- **PRs**: open GitHub pull requests for the space's repo in three sections: This branch, Review requested and My pull requests, with a badge for reviews waiting on you.
- **Agents**: every agent and its helpers, with status.
- **Dock**: a row of space marks at the bottom. Click one, or swipe horizontally on the trackpad anywhere over the sidebar, to switch spaces with a slide animation.
- Collapse the sidebar with `cmd-s`. Hold the pointer at the window's left edge to peek at it while collapsed.

### Pull request tabs
Click a PR to open it as a tab with Walkthrough, Impact, Description and Files:
- **Walkthrough**: your local `claude` CLI reads the diff and returns a summary, the order to read the change, risks and questions, and the key files.
- **Impact**: `claude` investigates the PR read-only and writes a briefing (what changes for users, blast radius, API/data/compatibility risk, release dependencies) with a Low/Medium/High risk pill.
- **Full walkthrough** opens a terminal tab with `claude` walking you through the code.
- **Files**: side-by-side diffs.

### Everywhere else
- **Resource usage on hover**: hover a pane header, a tab, an agent or a space in the dock to see CPU, memory and disk usage of everything running in it (macOS).
- **Drag tabs** to reorder them live.
- **Tinted frame**: the sidebar, tab bar and gaps take a muted gradient from each space's color.
- **Mobile Run**: when the space is a mobile project (Android/Gradle, iOS/Xcode, Kotlin Multiplatform, Flutter, React Native), the tab bar shows an Xcode-style Run/Stop toolbar with an Android | iOS switch and a scheme › device picker. The run terminal keeps streaming the app's logs.
- **Themes**: `ios-soft` (the layout's dark theme), `soft-gray`, `soft-gray-colorblind` (red→orange and green→blue for protanopia/deuteranopia) and `deep-blue`.

## Keyboard shortcuts

| Keys | What it does |
|---|---|
| `cmd-shift-o` | Open Quickly: fuzzy-find any file in the project |
| `cmd-shift-f` | Find in Project: search text across the project |
| `ctrl-tab` / `ctrl-shift-tab` | Recent-tab switcher, across all spaces (hold `ctrl`, press `tab` to step) |
| `cmd-p` | Space and tab picker |
| `cmd-shift-p` | Command palette |
| `cmd-s` | Show or hide the sidebar |
| `cmd-shift-e` | Show Files in the sidebar |
| `cmd-shift-g` | Open the Git History graph tab |
| `cmd-r` / `cmd-.` | Run / stop the mobile app |
| `cmd-t` | New tab |
| `cmd-w` | Close the focused pane |
| `cmd-shift-w` | Close the tab |
| `cmd-1` … `cmd-9` | Go to tab 1–9 |
| `cmd-shift-[` / `cmd-shift-]` | Previous / next tab |
| `cmd-shift-left` / `cmd-shift-right` | Move the current tab left / right |
| `ctrl-1` … `ctrl-9` | Go to space 1–9 |
| `cmd-alt-[` / `cmd-alt-]` | Previous / next space |
| `cmd-n` | New space |
| `cmd-[` / `cmd-]` | Previous / next agent |
| `cmd-d` / `cmd-shift-d` | Split right / down |
| `cmd-alt-arrows` | Move focus between panes |
| `cmd-alt-shift-arrows` | Swap panes |
| `cmd-shift-enter` | Zoom the pane |
| `f2` / `shift-f2` | Rename tab / space |
| `cmd-f` | Search in the terminal |
| `cmd-l` style editing | `alt-left/right` jump words, `cmd-left/right` line start/end, `alt-backspace` / `cmd-backspace` delete word / line |
| `cmd-shift-l` | Switch layout |
| `cmd-=` / `cmd--` / `cmd-0` | Zoom in / out / reset |
| `cmd-,` | Settings |
| `cmd-/` | Help |

## Requirements

- The Herdr app, version 0.1.21 or later, on macOS (most of it works on Linux and Windows; resource usage and iOS runs are macOS only).
- `git` for the Files and Git panels and Find in Project.
- [GitHub CLI](https://cli.github.com) (`gh`), signed in, for the PRs panel and PR tabs.
- [Claude Code](https://claude.com/claude-code) (`claude`), signed in, for PR Walkthrough and Impact.
- For Mobile Run: Xcode for iOS, the Android SDK (`adb`) for Android, or Flutter / React Native tooling for those projects.

## Install

The quickest way: open a terminal in Herdr, start your coding agent, and ask it to *"add the Herdr layout from https://github.com/Marc-Jalkh/herdr-config"*. Herdr's own `AGENTS.md` tells it how to copy the files without overwriting yours.

By hand:

1. Clone the repo:

   ```sh
   git clone https://github.com/Marc-Jalkh/herdr-config.git
   cd herdr-config
   ```

2. Check that none of these names exist yet in your Herdr folder (`~/.config/herdr-app`): `layouts/my-main.json`, the folders in `mods/` and the files in `themes/`. If one does, rename the new one before copying (see [Name clashes](#name-clashes)).

3. Copy the layout, mods and themes:

   ```sh
   cp -n layouts/my-main.json ~/.config/herdr-app/layouts/
   cp -Rn mods/* ~/.config/herdr-app/mods/
   cp -n themes/*.json ~/.config/herdr-app/themes/
   ```

4. Add the shortcuts. If you never edited `~/.config/herdr-app/keys.json`, copy this one over it:

   ```sh
   cp keys.json ~/.config/herdr-app/keys.json
   ```

   If you have your own shortcuts, merge the `global` and `terminal` sections of this `keys.json` into yours instead. Once `keys.json` is edited, Herdr stops adding new default shortcuts to it on upgrade.

5. Check every mod loads:

   ```sh
   for m in mods/*/; do herdr-app check ~/.config/herdr-app/mods/$(basename $m); done
   ```

6. Switch to the layout:

   ```sh
   herdr-app do layout.switch --name my-main
   ```

   Or press `ctrl-shift-l` (`cmd-shift-l` with these keys) until "Herdr + Files" shows, or pick it in Settings → Look.

7. Optional: in Settings → Look, set Pane gaps to 8 and Sidebar button to Hide. To use another theme, pick it in the theme menu. For the same terminal text, add to `~/.config/herdr-app/settings.json`:

   ```json
   { "terminal_line_height": 1.2, "font_weight": 500, "font_weight_bold": 700 }
   ```

8. Optional: copy `AGENTS.local.md` to `~/.config/herdr-app/AGENTS.local.md` (or append it to yours). It explains how the layout and mods are built, so coding agents can change them safely.

`ctrl-shift-l` (or `cmd-shift-l`) switches back to your previous layout at any time, and `ctrl-alt-shift-escape` always resets to Herdr's default layout.

## Name clashes

The mods talk to each other by name (`my-side`, `my-tabs`, `my-files`, `my-git`, `my-pane`, `my-prs`, `my-toast`, `pr-view`, `file-view`, `quick-open`, `quick-find`, `tab-switcher`, `mobile-run`). If you already have a mod with one of these names, rename the new folder and replace the old name everywhere in `layouts/my-main.json`, `keys.json` and the files in `mods/` (including `mods/<name>/` asset paths).

## Uninstall

Switch to another layout, then delete `layouts/my-main.json`, the mod folders listed above and the four themes from `~/.config/herdr-app`, and restore your `keys.json`.

## Credits

File icons in `mods/my-files/icons-mit/` are from the [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT, license in that folder).
