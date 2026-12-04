"""List the Skills, Tools and model profiles a run can select, for the Robo-Pi TUI home and library screens."""

from hashlib import sha256
import json
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory

from .external_skills import skill_metadata, stage_skills
from .registry import Tool, ToolRegistry, official_version, stage_tools
from .repl_methods import REQUIRED, packaged_method_files, select_methods
from .schemas import TOOLS
from .tools import official_selection
from .trial import ROOT


EMBODIED = ROOT / "integrations/embodied"
LIBRARY = EMBODIED / "skills/general"
EXAMPLE_TOOLS = EMBODIED / "examples/policies"
PROFILES = EMBODIED / "models.json"
TITLE = re.compile(r"^#\s+(?:\d\d\s+)?(.+)$", re.MULTILINE)
DESCRIPTION = re.compile(r"\A---\s*\n.*?^description:\s*(.+?)\s*$", re.MULTILINE | re.DOTALL)


def shown(path):
    """Repository-relative inside this checkout, absolute elsewhere."""
    path = Path(path).expanduser().resolve()
    return path.relative_to(ROOT).as_posix() if path.is_relative_to(ROOT) else str(path)


def group_description(entry):
    text = entry.read_text(encoding="utf-8-sig")
    try:
        return skill_metadata(text, entry).get("description")
    except ImportError:  # PyYAML comes with the [efe] extra. Packaged groups keep their description on one line.
        match = DESCRIPTION.search(text)
        return match[1] if match else None


def snapshot(library):
    try:
        data = json.loads((library / "SNAPSHOT.json").read_bytes())
    except (OSError, ValueError):
        return None
    source = data.get("source", {})
    return {"path": shown(library / "SNAPSHOT.json"), "repository": source.get("repository"),
            "commit": source.get("working_tree_commit"), "source_path": source.get("path"),
            "methods": data.get("methods"), "adaptations": data.get("pi_embodied_adaptations", {})}


def skills(library=LIBRARY, directories=(), *, general="on", include=(), exclude=(), reading=REQUIRED):
    """Every packaged group and method plus --skill bundles, each marked with what select_methods picks."""
    catalog = packaged_method_files(library)
    provenance = snapshot(library)
    adaptations = provenance["adaptations"] if provenance else {}
    with TemporaryDirectory() as tmp:
        staged = stage_skills(directories, Path(tmp) / "skills") if directories else []
    sources = {}
    for directory in directories:
        entry = Path(directory).expanduser() / "SKILL.md"
        sources[skill_metadata(entry.read_text(encoding="utf-8-sig"), entry)["name"]] = directory
    error = None
    try:
        packaged, external = select_methods(library, general, staged, include=include, exclude=exclude, reading=reading)
    except ValueError as problem:
        packaged, external, error = {}, [], str(problem)
    groups = {}
    for name, (path, condition) in catalog.items():
        group = path.parent.name
        if group not in groups:
            entry = path.parent / "SKILL.md"
            groups[group] = {"name": group, "description": group_description(entry), "path": shown(entry),
                             "methods": []}
        body = path.read_bytes()
        title = TITLE.search(body.decode())
        groups[group]["methods"].append({
            "name": name, "number": path.name[:2], "title": title[1].strip() if title else name, "when": condition,
            "path": shown(path), "sha256": sha256(body).hexdigest(), "selected": name in packaged,
            "adaptation": adaptations.get(f"{group}/{path.name}"),
        })
    selected = {item.name for item in external}
    bundles = [{"name": skill.name, "description": skill.description, "path": shown(sources[skill.name]),
                "sha256": skill.sha256, "readable": not skill.disable_model_invocation,
                "selected": skill.name in selected} for skill in staged]
    return {"library": shown(library), "snapshot": provenance,
            "selection": {"general_skills": general, "skill_reading": reading, "include": list(include),
                          "exclude": list(exclude)},
            "groups": sorted(groups.values(), key=lambda group: group["methods"][0]["number"]),
            "bundles": bundles, "error": error}


def tools(directories=(), examples=(EXAMPLE_TOOLS,), *, official="on", include=(), exclude=()):
    """Official Tools, --tool bundles and example bundles, each marked with what a run with these flags registers."""
    chosen = official_selection(official, include)
    registry = ToolRegistry()
    for name, (description, schema) in TOOLS.items():
        registry.register(Tool(name, description, schema, lambda ctx, args: None, requires=(name,)),
                          source="official", digest=official_version())
    passed = [Path(directory).expanduser().resolve() for directory in directories]
    bundles = [*passed, *(path for path in map(Path.resolve, examples) if path not in passed)]
    bundle_of, errors = {}, []
    with TemporaryDirectory() as tmp:
        for index, directory in enumerate(bundles):
            staged = Path(tmp) / str(index)
            before = set(registry.entries)
            try:
                registry.load(stage_tools([directory], staged), staged)
            except Exception as error:  # Importing a developer bundle can raise anything.
                errors.append({"bundle": shown(directory), "error": str(error)})
                continue
            bundle_of.update(dict.fromkeys(set(registry.entries) - before, directory))
    items = []
    for name, tool in registry.entries.items():
        identity = registry.identities[name]
        bundle = bundle_of.get(name)
        selected = name in chosen if bundle is None else bundle in passed
        items.append({"name": name, "description": tool.description, "input_schema": tool.input_schema,
                      "requires": identity["requires"], "version": identity["version"], "source": identity["source"],
                      "bundle": shown(bundle) if bundle else None, "example": bundle is not None and bundle not in passed,
                      "selected": selected and name not in exclude})
    return {"official_version": official_version(),
            "selection": {"official_tools": official, "include": list(include), "exclude": list(exclude),
                          "bundles": [shown(path) for path in passed]},
            "items": items, "errors": errors}


def profiles(path=PROFILES):
    """Each profile's fields and whether its environment variables are set. Values are never read out."""
    items = []
    for name, data in json.loads(path.read_bytes()).items():
        routes = [("", data), *(("fallback ", route) for route in data.get("fallbacks", []))]
        variables = [{"name": route[key], "role": prefix + role, "set": bool(os.environ.get(route[key]))}
                     for prefix, route in routes for key, role in (("url_env", "url"), ("key_env", "key"))
                     if key in route]
        missing = [item["name"] for item in variables if item["role"] in ("url", "key") and not item["set"]]
        fields = {key: data.get(key) for key in ("model", "api", "auth", "url", "context_window", "max_input_tokens",
                                                 "max_output_tokens", "max_images", "thinking",
                                                 "request_timeout_seconds")}
        items.append({"name": name, **fields, "fallbacks": len(data.get("fallbacks", [])), "env": variables,
                      "ready": not missing, "missing": missing})
    return {"path": shown(path), "items": items}


def inventory(*, skill_dirs=(), general_skills="on", include_skills=(), exclude_skills=(), skill_reading=REQUIRED,
              tool_dirs=(), example_tools=(EXAMPLE_TOOLS,), official_tools="on", include_tools=(), exclude_tools=(),
              profiles_path=PROFILES):
    return {"version": 1,
            "skills": skills(LIBRARY, skill_dirs, general=general_skills, include=include_skills,
                             exclude=exclude_skills, reading=skill_reading),
            "tools": tools(tool_dirs, example_tools, official=official_tools, include=include_tools,
                           exclude=exclude_tools),
            "profiles": profiles(profiles_path)}


def render_text(report):
    skill_part, tool_part, profile_part = report["skills"], report["tools"], report["profiles"]
    mark = {True: "✓", False: "○"}
    methods = sum(len(group["methods"]) for group in skill_part["groups"])
    lines = [f"SKILLS  {methods} methods in {len(skill_part['groups'])} groups · {skill_part['library']}"]
    for group in skill_part["groups"]:
        lines.append(f"  {group['name']}  {group['description'] or ''}".rstrip())
        lines.extend(f"    {mark[m['selected']]} {m['number']} {m['name']:<30} {m['when']}" for m in group["methods"])
    lines.extend(f"  {mark[b['selected']]} {b['name']}  --skill {b['path']}" for b in skill_part["bundles"])
    if skill_part["error"]:
        lines.append(f"  ! {skill_part['error']}")
    lines += ["", f"TOOLS  {len(tool_part['items'])}"]
    lines.extend(f"  {mark[t['selected']]} {t['name']:<26} {t['source']:<20} {t['description']}"
                 for t in tool_part["items"])
    lines.extend(f"  ✗ {error['bundle']}: {error['error']}" for error in tool_part["errors"])
    lines += ["", f"MODEL PROFILES  {profile_part['path']}"]
    for item in profile_part["items"]:
        state = "ready" if item["ready"] else "needs " + " + ".join(item["missing"])
        lines.append(f"  {'✓' if item['ready'] else '✗'} {item['name']:<8} {item['model']:<18} {state}")
    lines += ["", "✓ selected for a run with these flags  ○ available"]
    return "\n".join(lines)


def main(args):
    report = inventory(
        skill_dirs=args.skill_dirs, general_skills=args.general_skills, include_skills=args.include_skill,
        exclude_skills=args.exclude_skill, skill_reading=args.skill_reading, tool_dirs=args.tool_dirs,
        official_tools=args.official_tools, include_tools=args.include_tool, exclude_tools=args.exclude_tool,
        profiles_path=args.profiles)
    print(json.dumps(report, ensure_ascii=False, indent=2) if args.json else render_text(report))
    return 0
