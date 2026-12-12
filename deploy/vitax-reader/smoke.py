"""Check public reader contracts without changing server state."""
import json
import sys
from urllib.parse import quote
from urllib.request import urlopen


def check(origin):
    def get(path):
        with urlopen(origin.rstrip("/") + path, timeout=15) as response:
            return response.read().decode("utf-8")

    assert "/desk/desk.js" in get("/")
    health = json.loads(get("/api/health"))
    assert health["status"] == "ok"
    digest = json.loads(get("/digest/status.json"))
    today = json.loads(get("/desk/today"))
    assert today["total"] > 0
    assert len(today["items"]) <= 3 and today["minutes"] <= 10
    article = json.loads(get("/desk/search?q=" + quote("Claude Code")))["items"][0]
    detail = json.loads(get("/desk/item/" + quote(article["id"], safe="")))
    assert detail["body_html"] and detail["snapshot"] == digest["snapshot_id"]
    assert "/assets/" in get("/library")
    print(health["release_id"], today["total"], "article groups")


if __name__ == "__main__":
    check(sys.argv[1])
