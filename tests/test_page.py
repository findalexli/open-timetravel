"""The project page in docs/."""

import hashlib
import re
from pathlib import Path

DOCS = Path(__file__).parent.parent / "docs"


def test_a_changed_script_or_style_gets_a_new_address():
    """The web host keeps both for hours, so an old one would be served with a new page."""
    asked = dict(re.findall(r'"(page\.js|style\.css)\?(\w+)"', (DOCS / "index.html").read_text()))
    assert asked == {
        name: hashlib.sha256((DOCS / name).read_bytes()).hexdigest()[:8] for name in ("page.js", "style.css")
    }
