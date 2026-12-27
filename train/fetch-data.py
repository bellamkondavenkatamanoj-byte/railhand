"""Download public training data into train/data (not committed). Usage: python3 train/fetch-data.py
  Banking77, PolyAI, CC BY 4.0                          -> Billing
  CLINC150, Larson et al. 2019, CC BY 3.0               -> Other
  Sentiment Labelled Sentences, Kotzias et al. 2015     -> Praise (positive Amazon and Yelp reviews)
  NLBSE 2024 issue reports                              -> Bug, Idea (titles only)
  GloVe word vectors, Stanford, as packed by wink-embeddings-sg-100d (MIT), 118 MB from npm
"""
import csv, io, json, random, re, tarfile, urllib.request, pathlib
RAW = "https://raw.githubusercontent.com/"
BANK = RAW + "PolyAI-LDN/task-specific-datasets/master/banking_data/%s.csv"
CLINC = RAW + "clinc/oos-eval/master/data/data_full.json"
SENT = RAW + "microsoft/ML-Server-Python-Samples/master/microsoftml/202/data/sentiment_analysis/%s_labelled.txt"
ISSUES = RAW + "nlbse2024/issue-report-classification/main/data/issues_%s.csv"
GLOVE = "https://registry.npmjs.org/wink-embeddings-sg-100d/-/wink-embeddings-sg-100d-1.1.0.tgz"
BILLING = {"card_payment_fee_charged", "transaction_charged_twice", "Refund_not_showing_up", "request_refund", "extra_charge_on_statement", "transfer_fee_charged", "card_payment_not_recognised", "direct_debit_payment_not_recognised", "top_up_by_card_charge", "cash_withdrawal_charge"}
OTHER = "weather directions book_flight book_hotel travel_suggestion restaurant_suggestion recipe meal_suggestion calendar meeting_schedule schedule_meeting definition translate time date traffic play_music fun_fact tell_joke how_old_are_you where_are_you_from next_holiday vaccines carry_on lost_luggage flight_status pto_request insurance current_location share_location change_language measurement_conversion oos how_busy distance international_visa shopping_list reminder".split()
WORDS = 40000
fetch = lambda u: urllib.request.urlopen(u, timeout=180).read()
csv.field_size_limit(10**8); random.seed(7)
out = pathlib.Path(__file__).parent / "data"; out.mkdir(exist_ok=True)
clinc = json.loads(fetch(CLINC))
praise = [l.rsplit("\t", 1)[0].strip() for n in ("amazon_cells", "yelp") for l in fetch(SENT % n).decode().splitlines() if l.endswith("\t1")]
random.shuffle(praise)
def title(t): return re.sub(r"^\s*(\[[^\]]*\]|bug|feature( request)?|suggestion)\s*[:\-]*\s*", "", t, flags=re.I).strip()
def pick(rows, n, label): return [[t, label] for t in random.sample(rows, min(n, len(rows)))]
for split, nb, no, ni in (("train", 450, 700, 450), ("test", 100, 100, 100)):
    bill = [r["text"].strip() for r in csv.DictReader(io.StringIO(fetch(BANK % split).decode())) if r["category"] in BILLING]
    oth = [t for t, i in clinc[split] + clinc["oos_" + split] if i in OTHER]
    iss = list(csv.DictReader(io.StringIO(fetch(ISSUES % split).decode())))
    rows = pick(bill, nb, "Billing") + pick(oth, no, "Other") + [[t, "Praise"] for t in (praise[:100] if split == "test" else praise[100:])]
    for kind, label in (("bug", "Bug"), ("feature", "Idea")): rows += pick([title(r["title"]) for r in iss if r["label"] == kind], ni, label)
    json.dump(rows, open(out / f"public-{split}.json", "w"), indent=0); print(split, len(rows))
g = json.load(tarfile.open(fileobj=io.BytesIO(fetch(GLOVE))).extractfile("package/wink-embeddings-sg-100d.json"))
words, vec = [w for w in g["words"] if re.fullmatch("[a-z]+", w)][:WORDS], g["vectors"]
json.dump({w: [round(x, 3) for x in vec[w][:100]] for w in words if w in vec}, open(out / "vectors.json", "w")); print("vectors", len(words))
