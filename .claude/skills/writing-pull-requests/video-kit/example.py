"""The review video of PR 168, as an example: venv/bin/python example.py <path to the archie repository>."""

# ruff: noqa: E501

import functools
import sys

import kit
from kit import Fact, Reveal, Say

BASE, HEAD = "682c14c5801dd41daaf52e84fc2882d3d732ed61", "bc2c2f95dfaabb220048fca2b6ae665d83295cf3"
FOLDER = "services/call-archie/call_archie"

talk = kit.Talk(
    "pr-168",
    [
        Say(
            "idea",
            "Until now you could talk to Call Archie, but it didn't know your news. With this PR, a call opens with today's "
            "brief and tells it story by story, like a radio show you can interrupt.",
        ),
        Say(
            "how",
            "After each story there are two seconds of quiet, and then the next one starts. At any point you can say next, "
            "jump to story three, or ask a question. To answer, Claude can read that story's newsletters, search your "
            "library, or search the web.",
            gap=0.6,
        ),
        Say(
            "place",
            "Three decisions shape how that works. The first is one you made in the design, which is that code keeps your "
            "place in the news, and Claude only tells the story it's handed. That means the order can be tested, and the "
            "price is about two hundred lines of code to look after. I'd keep it.",
            gap=0.5,
        ),
        Say(
            "heard",
            "The second is when a story counts as heard, because heard stories are skipped on your next call. The rule is "
            "two full sentences. But the brief gets rewritten during the day, so a story counts as the same one if it "
            "shares a newsletter and enough of the headline. The catch is that a real update with a similar headline "
            "can be skipped too. I'd keep the rule and see how often that happens.",
            gap=0.5,
        ),
        Say(
            "web",
            "The third one is web search. So what could go wrong? A malicious newsletter could tell Claude to put something "
            "private from your library into a search. That would reach the search provider, but it couldn't change your "
            "data. The guard is one line in the instructions, and we could go further by turning search off once a call has "
            "read your library. I'd accept the risk, but this one's your call.",
            gap=0.7,
        ),
        Say(
            "loop",
            "Now let's look at how the show runs in the code. This check runs five times a second, and while anyone is "
            "talking, or an answer is on its way, the clock starts over.",
        ),
        Say("tell", "Once it's been quiet for long enough, the next story goes to Claude to tell."),
        Say(
            "waits",
            "The waits sit together at the top of the file, so they're easy to tune. It's two seconds after a story, and "
            "four after an answer.",
            gap=0.6,
        ),
        Say(
            "count",
            "This is the rule for what counts as heard. Each sentence is counted as it plays, and at two, the story is "
            "marked.",
        ),
        Say(
            "same",
            "And this is how it recognizes a story after a rewrite. If they don't share a newsletter, it's a different "
            "story. If they do, then at least thirty percent of the headline words have to match.",
            gap=0.6,
        ),
        Say(
            "guard",
            "Here's that guard against a malicious newsletter. If you read one line in this PR, make it this one.",
            gap=0.6,
        ),
        Say(
            "cough",
            "What about interruptions, though? Before, a cough while Archie was preparing a story would have dropped it. "
            "Now the story survives, unless you say real words.",
            gap=0.7,
        ),
        Say(
            "unsure",
            "I ran this against a test database with the key from PR 167, and it could read the brief, but not "
            "your cards, and it couldn't change anything. What I'm less sure about is the real thing. It hasn't had a call with the real Claude and the real "
            "voices yet. And if one of those fails in the middle of a call, the retry we planned isn't built.",
            gap=0.6,
            spoken="I ran this against a test database with the key from PR one sixty-seven, and it could read the brief, "
            "but not your cards, and it couldn't change anything. What I'm less sure about is the real thing. It hasn't had a call with the real Claude and "
            "the real voices yet. And if one of those fails in the middle of a call, the retry we planned isn't built.",
        ),
        Say(
            "ask",
            "Which leaves one question for you. Are you okay with web search being on during calls? If you are, merge PR 167 "
            "first, then try a real call, and merge this one if you like how it sounds.",
            gap=1.2,
            spoken="Which leaves one question for you. Are you okay with web search being on during calls? If you are, merge "
            "PR one sixty-seven first, then try a real call, and merge this one if you like how it sounds.",
        ),
    ],
)
at, start = talk.at, talk.start
video = kit.Video(
    talk, chapters=[("The idea", "idea"), ("The decisions", "place"), ("The code", "loop"), ("Your call", "unsure")]
)

# The picture: today's stories on the right, and what a question can reach on the left until the decision cards need it.
STORIES = [
    "Invented bridge opens",
    "Robot gardener wins",
    "Tiny island votes",
    "New comet spotted",
    "Old library reopens",
]
LOOKUPS = ["This story's newsletters", "Your library", "The web"]
stories = "".join(f'<div class="story" id="story{n}"><b>{n + 1}</b>{name}</div>' for n, name in enumerate(STORIES))
lookups = "".join(f'<div class="lookup" id="lookup{n}">{name}</div>' for n, name in enumerate(LOOKUPS))
told, skipped = '{background:"#7dd3a0",color:"#0d2b1a",duration:.35}', "{opacity:.35,duration:.35}"
idle = '{background:"#17486b",color:"#fff",duration:.3}'
video.picture(
    body=f'<div id="brief"><h3>Today\'s brief</h3>{stories}</div>'
    f'<div id="intro"><h2>Call Archie</h2><p>The day\'s news, with follow-ups</p></div>'
    f'<div id="caller"><div class="said" id="said0">“Next”</div><div class="said" id="said1">“Story three”</div>'
    f'<div class="said" id="said2">“Why does that matter?”</div>{lookups}</div>'
    '<div id="leak"><svg width="820" height="640" stroke-width="10"><path id="wire0" d="M185 130V255H410" stroke="#8ba3b5" fill="none"/>'
    '<path id="wire1" d="M635 130V255H410" stroke="#8ba3b5" fill="none"/><path id="wire2" d="M410 380V510" stroke="#8ba3b5"/></svg>'
    '<div class="node" id="mail" style="left:0;top:0;width:370px">A newsletter</div>'
    '<div class="node" style="left:450px;top:0;width:370px">Your library</div>'
    '<div class="node" style="left:225px;top:250px;width:370px">Claude</div>'
    '<div class="node" id="search" style="left:225px;top:510px;width:370px">Web search</div>'
    '<div class="carried" id="carried">something private</div></div>',
    style="""
#brief{position:absolute;left:1010px;top:140px;width:820px}
#brief h3{font-size:40px;color:#a9cbe2;margin-bottom:22px}
.story{display:flex;align-items:center;gap:26px;height:98px;margin-bottom:16px;border-radius:22px;background:#17486b;
  padding:0 30px;font-size:40px;font-weight:650}
.story b{width:44px;font-size:36px;opacity:.75}
#caller{position:absolute;left:90px;top:140px;width:820px}
.said{display:inline-block;margin:0 18px 26px 0;padding:18px 32px;border-radius:34px;background:#ffd166;color:#2a2000;
  font-size:42px;font-weight:650}
.lookup{height:98px;margin-bottom:16px;border-radius:22px;background:#fff6e5;color:#17324a;padding:0 34px;font-size:42px;
  font-weight:650;display:flex;align-items:center}
#intro{position:absolute;left:90px;top:300px}
#intro h2{font-size:120px;letter-spacing:-.03em}
#intro p{font-size:46px;color:#a9cbe2;font-weight:600;margin-top:16px}
#leak{position:absolute;left:1010px;top:150px;width:820px;height:640px;opacity:0}
#leak svg{position:absolute;inset:0}
.node{position:absolute;height:130px;border-radius:28px;background:#fff6e5;color:#17324a;font-size:42px;font-weight:700;
  display:grid;place-items:center}
.carried{position:absolute;left:440px;top:432px;font-size:36px;font-weight:650;color:#ffc1ba}
""",
    script=f"""
off("#intro",{start("how") - 0.3:.2f});on("#brief",{at("idea", "a call opens"):.2f});
["#said0","#said1","#said2","#lookup0","#lookup1","#lookup2"].forEach(s=>tl.set(s,{{opacity:0}},0));
tl.to("#story0",{told},{at("idea", "tells it"):.2f});
tl.to("#story0",{idle},{at("how", "and then"):.2f});tl.to("#story1",{told},{at("how", "and then"):.2f});
on("#said0",{at("how", "say next"):.2f});tl.to("#story1",{idle},{at("how", "say next") + 0.3:.2f});
tl.to("#story2",{told},{at("how", "say next") + 0.3:.2f});
on("#said1",{at("how", "jump to"):.2f});on("#said2",{at("how", "ask a question"):.2f});
on("#lookup0",{at("how", "that story's"):.2f});on("#lookup1",{at("how", "search your"):.2f});
on("#lookup2",{at("how", "search the web"):.2f});
off("#caller",{start("place") - 0.3:.2f});
tl.to("#story2",{idle},{start("heard"):.2f});
tl.to(["#story0","#story1"],{skipped},{at("heard", "are skipped"):.2f});
tl.to("#story1",{{background:"#5b1f2b",opacity:1,duration:.35}},{at("heard", "a real update"):.2f});
off("#brief",{start("web") - 0.3:.2f});fade("#leak",{start("web"):.2f});tl.set("#carried",{{opacity:0}},0);
tl.to("#mail",{{background:"#c8374a",color:"#fff",duration:.35}},{at("web", "A malicious"):.2f});
tl.to(["#wire0","#wire2"],{{stroke:"#ff8f86",duration:.35}},{at("web", "tell Claude"):.2f});
on("#carried",{at("web", "something"):.2f});
""",
)

video.decision(
    1,
    "Code keeps the place",
    [
        Fact("Instead of", "Claude keeping track", at("place", "and Claude only")),
        Fact("Gain", "the order can be tested", at("place", "That means")),
        Fact("Price", "about 200 lines to look after", at("place", "price is")),
    ],
    verdict=Reveal("I'd keep it", at("place", "I'd keep")),
    show=at("place", "The first is"),
    hide=start("heard") - 0.4,
)
video.decision(
    2,
    "What counts as heard",
    [
        Fact("Heard", "after two full sentences", at("heard", "The rule is")),
        Fact("Same story", "same newsletter, similar headline", at("heard", "so a story")),
        Fact("Price", "a real update can be skipped", at("heard", "The catch"), bad=True),
    ],
    verdict=Reveal("I'd keep it", at("heard", "I'd keep")),
    show=start("heard"),
    hide=start("web") - 0.4,
)
video.decision(
    3,
    "Web search",
    [
        Fact("Gain", "answers beyond your library", at("web", "The third") + 0.6),
        Fact("Worst case", "private info ends up in a web search", at("web", "A malicious"), bad=True),
        Fact("Guard today", "one line in the instructions", at("web", "The guard")),
        Fact("Instead", "turn it off after a lookup", at("web", "we could")),
    ],
    verdict=Reveal("Your call", at("web", "this one's")),
    show=start("web"),
    hide=start("loop") - 0.3,
    yours=True,
)

lines = functools.partial(kit.diff, sys.argv[1], base=BASE, head=HEAD)
NEWS, PROMPTS, TURNS = f"{FOLDER}/news.py", f"{FOLDER}/prompts.py", f"{FOLDER}/turns.py"
video.code(
    lines(path=NEWS, first=202, last=209),
    file="news.py",
    label="Decision 1 · Code keeps the place",
    show=start("loop") - 0.3,
    focus=(205, 207),
    focus_at=at("loop", "while anyone"),
)
video.code(
    lines(path=NEWS, first=208, last=216),
    file="news.py",
    label="Decision 1 · Code keeps the place",
    show=start("tell") - 0.3,
    focus=(212, 215),
    focus_at=start("tell") + 0.3,
)
video.code(
    lines(path=NEWS, first=16, last=23),
    file="news.py",
    label="The waits",
    show=start("waits") - 0.3,
    focus=(17, 18),
    focus_at=at("waits", "It's two"),
)
video.code(
    lines(path=NEWS, first=134, last=142),
    file="news.py",
    label="Decision 2 · What counts as heard",
    show=start("count") - 0.3,
    focus=(137, 139),
    focus_at=at("count", "Each sentence"),
)
video.code(
    lines(path=NEWS, first=38, last=47),
    file="news.py",
    label="Decision 2 · What counts as heard",
    show=start("same") - 0.3,
    focus=(44, 47),
    focus_at=at("same", "If they don't"),
)
video.code(
    lines(path=PROMPTS, first=28, last=38),
    file="prompts.py",
    label="Decision 3 · Web search",
    show=start("guard") - 0.3,
    focus=(36, 36),
    focus_at=start("guard") + 0.6,
    yours=True,
)
video.code(
    lines(path=TURNS, first=113, last=118),
    file="turns.py",
    label="Taking turns",
    show=start("cough") - 0.3,
    focus=(116, 117),
    focus_at=at("cough", "Before"),
)
video.closing(
    checked=[Reveal("It reads the brief, and can't change anything", at("unsure", "it could read"))],
    unsure=[
        Reveal("No call yet with the real Claude and voices", at("unsure", "It hasn't")),
        Reveal("The retry when one of them fails isn't built", at("unsure", "the retry")),
    ],
    unsure_at=start("unsure") - 0.3,
    question=Reveal("Are you okay with web search during calls?", at("ask", "Are you")),
    detail=Reveal("It could carry something private into a search", at("ask", "during calls")),
    steps=[
        Reveal("Merge PR 167", at("ask", "merge PR")),
        Reveal("Try a real call", at("ask", "then try")),
        Reveal("Merge PR 168", at("ask", "merge this")),
    ],
    ask_at=start("ask") - 0.2,
)
video.save()
