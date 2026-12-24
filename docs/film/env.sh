# Shared by the other scripts, which source it.
FILM="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$FILM"

# Blender and ba get this link, because the folder's own path may contain spaces.
STAGE=/tmp/robo-pi-film
ln -sfn "$FILM/scene" "$STAGE"

need() {
	for c in "$@"; do
		command -v "$c" > /dev/null || { echo "$c is missing. README.md says where to get it." >&2; exit 1; }
	done
}
