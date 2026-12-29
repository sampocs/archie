// Gives the signed-in test user one processed Library item without a model: a seeded card set, saved into a Chat item.
// Leaves its id in `output.itemId`.
const api = typeof ARCHIE_API_URL === "undefined" ? "http://localhost:8000" : ARCHIE_API_URL;

function post(path, body, key) {
  const headers = { "Content-Type": "application/json" };
  if (key) headers.Authorization = "Bearer " + key;
  const response = http.post(api + path, { headers: headers, body: JSON.stringify(body) });
  if (!response.ok) throw new Error(path + " answered " + response.status);
  return json(response.body);
}

const key = post("/test/session", { apple_sub: "test-user" }).session_key;
const cardSet = post(
  "/test/card-sets",
  {
    title: "Seeded item",
    cheat_sheet: "## Seeded\n\nA short sheet.",
    cards: [
      { kind: "concept", question: "What is seeded?", answer: "This item." },
      { kind: "concept", question: "Who seeded it?", answer: "The flow." },
      { kind: "concept", question: "Why seed it?", answer: "To skip the model." },
    ],
  },
  key,
);
output.itemId = post("/ask/card-sets/" + cardSet.id + "/save", { kept: [0, 1, 2] }, key).saved_source_id;
