"""Stage portable SKILL.md directories and identify the exact bundle used in a trial."""

from dataclasses import dataclass
from hashlib import file_digest, sha256
from pathlib import Path
import re
import shutil

from .resources import encode


SKILL_MOUNT = Path("/opt/pi-embodied-skills")
SKILL_NAME = re.compile(r"[a-z0-9]+(?:-[a-z0-9]+)*")


@dataclass(frozen=True)
class ExternalSkill:
    name: str
    description: str
    sha256: str
    disable_model_invocation: bool = False

    def __post_init__(self):
        if not isinstance(self.name, str) or len(self.name) > 64 or not SKILL_NAME.fullmatch(self.name):
            raise ValueError(f"Invalid skill name {self.name!r}; use lowercase letters, digits and single hyphens")
        if not isinstance(self.description, str) or not self.description.strip():
            raise ValueError(f"Skill {self.name!r} requires a description")

    @property
    def entry(self):
        return self.path()

    def path(self, root=None):
        return (Path(root) if root is not None else SKILL_MOUNT) / self.name / "SKILL.md"


def bundle_digest(directory):
    """Hash relative paths, entry types, file contents, executable bits and link destinations."""
    if directory.is_symlink() or not directory.is_dir():
        raise ValueError(f"Missing skill directory {directory}")
    digest = sha256()
    for path in sorted(directory.rglob("*")):
        relative = path.relative_to(directory)
        if "__pycache__" in relative.parts or path.suffix == ".pyc":
            continue
        rel = relative.as_posix()
        if path.is_symlink():
            target = path.readlink()
            if target.is_absolute() or not path.resolve(strict=True).is_relative_to(directory.resolve()):
                raise ValueError(f"Skill link {rel!r} must resolve inside its own directory")
            item = [rel, "link", str(target)]
        elif path.is_dir():
            item = [rel, "directory"]
        elif path.is_file():
            with path.open("rb") as stream:
                item = [rel, "file", bool(path.stat().st_mode & 0o111), file_digest(stream, "sha256").hexdigest()]
        else:
            raise ValueError(f"Unsupported skill file {rel!r}")
        digest.update(encode(item) + b"\n")
    return digest.hexdigest()


def skill_metadata(text, entry):
    import yaml  # The EFE operator dependency is needed only during prepare.

    header = re.match(r"\A---[^\S\n]*\n(.*?)^---[^\S\n]*(?:\n|$)", text, re.MULTILINE | re.DOTALL)
    if not header:
        raise ValueError(f"Expected YAML frontmatter in {entry}")
    try:
        document = yaml.compose(header[1], Loader=yaml.SafeLoader)
    except yaml.YAMLError as error:
        raise ValueError(f"Invalid YAML frontmatter in {entry}: {error}") from error
    if not isinstance(document, yaml.MappingNode):
        raise ValueError(f"Expected name and description in {entry}")
    fields = {}
    for key, node in document.value:
        if not isinstance(key, yaml.ScalarNode) or key.value not in ("name", "description", "disable-model-invocation"):
            continue
        if key.value in fields or not isinstance(node, yaml.ScalarNode):
            raise ValueError(f"Expected one scalar value for {key.value!r} in {entry}")
        kind = node.tag.rsplit(":", 1)[-1]
        # Pi uses YAML 1.2: plain yes/on and dates are strings, and only an actual true hides a skill.
        is_bool = kind == "bool" and node.value.lower() in ("true", "false")
        if key.value == "disable-model-invocation":
            fields[key.value] = is_bool and node.value.lower() == "true"
        elif kind in ("str", "timestamp") or (kind == "bool" and not is_bool):
            fields[key.value] = node.value
        else:
            raise ValueError(f"Expected text for {key.value!r} in {entry}")
    return fields


def copy_bundle(source, incoming, entry):
    if not (source / entry).is_file():
        raise ValueError(f"Expected {source / entry}")
    if incoming.resolve().is_relative_to(source):
        raise ValueError(f"Choose an output directory outside the bundle {source}")
    shutil.copytree(source, incoming, symlinks=True, ignore=shutil.ignore_patterns(".git", "__pycache__", "*.pyc"))
    checksum = bundle_digest(incoming)
    # Bind mounts may run as a different uid from the developer who created the files.
    for path in (incoming, *incoming.rglob("*")):
        if not path.is_symlink():
            path.chmod(0o755 if path.is_dir() or path.stat().st_mode & 0o111 else 0o644)
    return checksum


def stage_skills(directories, destination, reserved_names=(), *, replacements=()):
    """Copy from the developer checkout into a private staging directory before publishing the job."""
    destination.mkdir()
    destination.chmod(0o755)  # The container's agent uid needs to traverse the bind mount.
    names = set(reserved_names)
    skills = {}
    replaced = set()
    for index, directory in enumerate((*directories, *replacements)):
        source = Path(directory).expanduser().resolve(strict=True)
        incoming = destination / ".incoming"
        checksum = copy_bundle(source, incoming, "SKILL.md")
        metadata = skill_metadata((incoming / "SKILL.md").read_text(encoding="utf-8-sig"), source / "SKILL.md")
        skill = ExternalSkill(metadata.get("name"), metadata.get("description"), checksum,
                              metadata.get("disable-model-invocation") is True)
        replace = index >= len(directories)
        if skill.name in replaced or (skill.name in names and not replace):
            raise ValueError(f"Duplicate skill or method name {skill.name!r} in {source}")
        if replace:
            if skill.name not in names:
                raise ValueError(f"Cannot replace unselected skill {skill.name!r}")
            replaced.add(skill.name)
            if skill.name in skills:
                shutil.rmtree(destination / skill.name)
        names.add(skill.name)
        incoming.rename(destination / skill.name)
        skills[skill.name] = skill
    return [skills[name] for name in sorted(skills)]
