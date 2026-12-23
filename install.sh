#!/bin/sh
# The same entry point serves the Pages installer and the installed update/uninstall commands.
# Keep the invocation last so a truncated download cannot start an installation.
set -eu

fail() {
    printf 'robo-pi: %s\n' "$*" >&2
    exit 1
}

cleanup() {
    # A signal can arrive immediately after the atomic switch. Never remove the active release.
    if [ -n "$stage" ] && [ "$(readlink "$base/current" || :)" != "${stage##*/}" ]; then
        if [ "$created_link" = yes ] && [ "$(readlink "$bin" || :)" = "$target" ]; then
            rm "$bin"
        fi
        rm -rf "$stage"
    fi
    rmdir "$base/.lock"
}

show_launch() {
    case ":${PATH:-}:" in
        *":$HOME/.local/bin:"*) ;;
        *)
            if ! manage_path add; then
                echo 'Add ~/.local/bin to PATH in your shell profile.'
            fi
            echo 'For this terminal, run:'
            echo '  export PATH="$HOME/.local/bin:$PATH"'
            ;;
    esac
    printf '%s\n' 'Run robo-pi to open Home, or robo-pi replay demo to explore the recorded trial.'
}

manage_path() {
    PATH="$base/current/node/bin:$PATH" node "$base/current/repo/scripts/robo-pi-path.mjs" "$1" "$base"
}

main() {
    umask 077
    case ${HOME:-} in /*) ;; *) fail 'Set HOME to an absolute directory.' ;; esac
    base="$HOME/.local/share/robo-pi"
    bin="$HOME/.local/bin/robo-pi"
    target="$base/current/repo/bin/robo-pi"
    operation=${1:-install}
    case "$operation" in
        install) ;;
        update|uninstall)
            [ -L "$base/current" ] && [ "$(cd "$base/current/repo" && pwd -P)" = "${2:-}" ] ||
                fail "Only a managed installation can $operation. This source checkout was left unchanged."
            ;;
        *) fail "Unknown operation: $operation" ;;
    esac
    if [ -e "$bin" ] || [ -L "$bin" ]; then
        [ "$(readlink "$bin" || :)" = "$target" ] || fail "Will not replace an unrelated command at $bin"
    fi
    mkdir -p "$HOME/.local/share"
    if mkdir "$base" 2>/dev/null; then
        : > "$base/.managed"
    elif [ -L "$base" ] || [ ! -f "$base/.managed" ]; then
        fail "Will not modify an unmanaged directory at $base"
    fi
    mkdir "$base/.lock" 2>/dev/null || fail "Another installation may be running. Check $base/.lock"
    stage=
    created_link=no
    trap cleanup EXIT
    trap 'exit 1' HUP INT TERM

    old=
    if [ -L "$base/current" ]; then
        old=$(readlink "$base/current")
        case "$old" in
            */*|*[!a-zA-Z0-9.]*|'') fail 'Invalid current release link.' ;;
            release.????????) ;;
            *) fail 'Invalid current release link.' ;;
        esac
        [ ! -L "$base/$old" ] && [ -f "$base/$old/.installed" ] || fail 'Unrecognized current release.'
    elif [ -e "$base/current" ]; then
        fail "Will not replace $base/current"
    fi

    if [ "$operation" = uninstall ]; then
        [ -n "$old" ] || fail 'No installed version found.'
        if [ -f "$base/profiles" ]; then
            manage_path remove || echo 'Check your shell profile for the Robo-Pi PATH entry.'
        fi
        if [ -L "$bin" ]; then rm "$bin"; fi
        rm "$base/current"
        rm -rf "$base/$old"
        rm -f "$base/.managed" "$base/profiles"
        rmdir "$base/.lock"
        trap - EXIT
        rmdir "$base" 2>/dev/null || printf 'Kept other files in %s\n' "$base"
        printf '%s\n' 'Robo-Pi uninstalled. Your runs and Pi configuration are unchanged.'
        return
    fi

    command -v git >/dev/null 2>&1 || fail 'Install Git and run the installer again.'
    repo=https://github.com/HenryLiu0405/robo-pi.git
    if [ "$operation" = update ]; then
        head=$(git ls-remote --exit-code "$repo" refs/heads/main)
        if [ "${head%%[[:space:]]*}" = "$(cat "$base/current/.installed")" ]; then
            printf 'Already up to date. '
            "$target" --version
            return
        fi
    fi

    stage=$(mktemp -d "$base/release.XXXXXXXX")
    printf '%s\n' 'Downloading Robo-Pi from the official main branch...'
    git clone --quiet --depth 1 --single-branch --no-tags --branch main "$repo" "$stage/repo"
    # Use the new revision's Node requirements, even when updating from an older installer.
    (cd "$stage" && sh repo/scripts/setup-robo-pi.sh)
    git -C "$stage/repo" rev-parse HEAD > "$stage/.installed"

    mkdir -p "$HOME/.local/bin"
    # Rename the link, never move a directory the user may currently be working in.
    ln -s "${stage##*/}" "$stage/next"
    if [ ! -L "$bin" ]; then
        ln -s "$target" "$bin"
        created_link=yes
    fi
    PATH="$stage/node/bin:$PATH" node -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' \
        "$stage/next" "$base/current"
    stage=
    if [ -n "$old" ]; then rm -rf "$base/$old"; fi
    "$target" --version
    show_launch
}

main "$@"
