"""Colours of the page, by token. Light values are the page's own (the v4 mockup and build/*.css); dark values are the Things 3 dark look.
build.py uses this to (1) write theme.css (the :root tokens, and the dark block under prefers-color-scheme), (2) replace the hard-coded
hex colours of the mockup's <style> block with var(--token), and (3) write dark-only rules for the hex colours that sit in SVG attributes
(fill="#..." and stroke="#..." in the JS strings), so the light page stays exactly as it was."""
import re

# token: (light, dark). Dark backgrounds are warm near-black greys, never #000. Pastel fills become low-alpha tints.
TOKENS = {
  # surfaces
  "bg":        ("#FFFFFF", "#1E1E1D"),
  "side":      ("#F5F6F7", "#252524"),
  "pop":       ("#FFFFFF", "#2B2B2A"),       # menus, popovers, the Cmd+P palette, the toast
  "fill0":     ("#FAFAFB", "#252524"),       # cards, notepads, inputs at rest
  "hover0":    ("#F7F7F9", "#2A2A29"),
  "field":     ("#F5F7FA", "#2A2A29"),       # a field with the keys, or a hover
  "hover1":    ("#F4F5F7", "#2D2D2C"),
  "fill1":     ("#F1F3F6", "#2E2E2D"),
  "chip":      ("#F0F0F2", "#343433"),       # chips, ghost buttons on hover
  "hover2":    ("#ECEDF0", "#383836"),
  "hover3":    ("#E6E6EA", "#3E3E3C"),
  "fill3":     ("#E1E3E8", "#454543"),
  "scroll":    ("#B9C2CF", "#555553"),
  "rule":      ("#E5E5EA", "#3A3A39"),
  "rulemid":   ("#ECECEF", "#323231"),
  "rulefaint": ("#F2F2F4", "#2E2E2D"),
  # text
  "ink":       ("#1C1C1E", "#ECECEA"),
  "ink2":      ("#3C3C43", "#C8C8C5"),
  "grey":      ("#8E8E93", "#A4A4A1"),
  "grey2":     ("#B8B8BD", "#7A7A78"),
  "icon":      ("#AEAEB2", "#7B7B79"),       # icon strokes
  # accent
  "blue":      ("#1A7CF9", "#4A9EFF"),
  "blue-solid":("#1A7CF9", "#2B78D8"),       # a solid blue fill that carries white text or a white tick
  "blue-solid-hover": ("#0F6DE6", "#3C89E6"),
  "blue-ink":  ("#0B4FB3", "#8CC0FF"),
  "blue-soft": ("#E7F0FD", "rgba(74,158,255,.16)"),
  "blue-soft-solid": ("#EAF3FE", "#253241"), # the same tint as an opaque colour, for the end of a gradient
  "blue-hover":("#D6E6FC", "rgba(74,158,255,.28)"),
  "blue-ring": ("#CFE1FD", "rgba(74,158,255,.42)"),
  "blue-tint": ("#F4F8FE", "rgba(74,158,255,.10)"),
  "blue-tint-rule": ("#D9E7FC", "rgba(74,158,255,.26)"),
  "tint-focus":("#F0F4FA", "rgba(74,158,255,.12)"),
  "sel":       ("#E3E8EF", "rgba(255,255,255,.11)"),
  "on-blue":   ("#FFFFFF", "#FFFFFF"),
  "inv-bg":    ("#1C1C1E", "#ECECEA"),
  "inv-ink":   ("#FFFFFF", "#1E1E1D"),
  "veil":      ("rgba(255,255,255,.95)", "rgba(30,30,29,.95)"),
  "ed-hover":  ("rgba(255,255,255,.7)", "rgba(255,255,255,.08)"),
  "shadow":    ("rgba(0,0,0,.12)", "rgba(0,0,0,.5)"),
  # status colours
  "yellow":    ("#FFD400", "#FFD60A"),
  "yellow-line":("#F2B400", "#E5B400"),
  "yellow-soft":("#FFF8D6", "rgba(255,214,10,.14)"),
  "yellow-ink":("#8A6D00", "#F0CB3E"),
  "yellow-rule":("#F3DE7A", "rgba(255,214,10,.40)"),
  "yellow-note-bg": ("#FFF8D6", "rgba(255,214,10,.14)"),
  "yellow-note-rule": ("#F0DE8A", "rgba(255,214,10,.34)"),
  "yellow-note-ink": ("#5C4A00", "#F0CB3E"),
  "danger":    ("#C62828", "#FF7B72"),
  "danger-soft":("#FDECEC", "rgba(255,92,80,.18)"),
  "ok":        ("#2E9E4F", "#4CC46B"),
  "ok-ink":    ("#2E7A45", "#5CCB78"),
  "ok-soft":   ("#DFF3E4", "rgba(76,196,107,.18)"),
  "other-soft":("#EBEBEE", "rgba(255,255,255,.12)"),
  "other":     ("#8A8A90", "#A4A4A1"),
  # what Claude is doing
  "a-explore": ("#12A594", "#2CC9B5"),
  "a-build":   ("#E8730C", "#FF9238"),
  "a-write":   ("#D6409F", "#F36FBE"),
  "a-run":     ("#2E9E4F", "#4CC46B"),
  "a-talk":    ("#8E5BD9", "#B58CF5"),
}

# hex (lower case) -> token, for CSS. Near-equal light colours share a token (the light page moves by 3/255 at most).
HEX = {
  "#ffffff":"bg", "#f5f6f7":"side", "#fafafb":"fill0", "#f7f7f9":"hover0", "#f6f6f8":"hover0", "#f5f7fa":"field", "#f5f6f8":"field",
  "#f4f5f7":"hover1", "#f1f3f6":"fill1", "#f2f3f5":"fill1", "#f0f0f2":"chip", "#ecedf0":"hover2", "#ebebee":"hover2",
  "#e6e6ea":"hover3", "#e9eaec":"hover3", "#e6e9ee":"hover3", "#e1e3e8":"fill3", "#b9c2cf":"scroll",
  "#e5e5ea":"rule", "#e3e5e9":"rule", "#ececef":"rulemid", "#e6e7ea":"rulemid", "#f2f2f4":"rulefaint",
  "#1c1c1e":"ink", "#3c3c43":"ink2", "#8e8e93":"grey", "#b8b8bd":"grey2", "#aeaeb2":"icon",
  "#1a7cf9":"blue", "#0f6de6":"blue-solid-hover", "#0b4fb3":"blue-ink", "#e7f0fd":"blue-soft", "#d6e6fc":"blue-hover",
  "#cfe1fd":"blue-ring", "#f4f8fe":"blue-tint", "#d9e7fc":"blue-tint-rule", "#f0f4fa":"tint-focus", "#e3e8ef":"sel",
  "#ffd400":"yellow", "#f2b400":"yellow-line", "#fff8d6":"yellow-soft", "#8a6d00":"yellow-ink", "#f3de7a":"yellow-rule",
  "#f0de8a":"yellow-note-rule", "#5c4a00":"yellow-note-ink", "#5c4800":"yellow-note-ink",
  "#c62828":"danger", "#fdecec":"danger-soft", "#2e9e4f":"ok", "#2e7a45":"ok-ink", "#dff3e4":"ok-soft", "#8a8a90":"other",
}
HEX_RE = re.compile(r"#[0-9a-fA-F]{3,8}\b")

def css_tokens():
    root = "".join(f"  --{k}:{v[0]};\n" for k, v in TOKENS.items())
    dark = "".join(f"    --{k}:{v[1]};\n" for k, v in TOKENS.items())
    return (":root{\n  color-scheme:light dark;\n" + root + "}\n"
            "@media (prefers-color-scheme: dark){\n  :root{\n" + dark + "  }\n}\n")

def themify_css(css):
    """Replace every hex colour of a CSS text with its token. #fff is a background (--bg) or white on a blue fill (--on-blue). Stops on an unknown hex."""
    def one_decl(m):
        prop, val = m.group(1), m.group(2)
        def sub(h):
            x = h.group(0).lower()
            if x in ("#fff", "#ffffff"):
                return "var(--bg)" if prop.lower() in ("background", "background-color") else "var(--on-blue)"
            if x not in HEX:
                raise SystemExit(f"thememap: no token for {x} in {prop}:{val[:50]}")
            return f"var(--{HEX[x]})"
        return prop + ":" + HEX_RE.sub(sub, val)
    # property and value: the value runs to ; or } or the end of the declaration
    css = re.sub(r"([A-Za-z-][\w-]*)\s*:([^;{}]*#[0-9a-fA-F]{3,8}\b[^;{}]*)", one_decl, css)
    return css.replace("rgba(255,255,255,.7)", "var(--ed-hover)").replace("0 8px 30px rgba(0,0,0,.12)", "0 8px 30px var(--shadow)")

def svg_dark_rules():
    """Dark-only rules for fill="#hex" and stroke="#hex" attributes in the JS strings."""
    out = []
    special = {("fill", "#1a7cf9"): "blue-solid", ("fill", "#fff"): "on-blue", ("stroke", "#fff"): "on-blue", ("fill", "#ffffff"): "on-blue"}
    for h, tok in sorted(HEX.items()):
        for attr in ("fill", "stroke"):
            t = special.get((attr, h), tok)
            out.append(f'[{attr}="{h}" i]{{{attr}:var(--{t})}}')
    # colours that exist only in SVG strings
    out.append('[fill="#fff" i]{fill:var(--on-blue)}')
    return "@media (prefers-color-scheme: dark){\n" + "\n".join(out) + "\n}\n"
