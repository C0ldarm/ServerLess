import json, os, time, urllib.parse
import boto3
from botocore.exceptions import ClientError

s3 = boto3.client("s3")
table = boto3.resource("dynamodb").Table(os.environ["TABLE_NAME"])
MODE = os.environ.get("MODE", "atomic")


def parse_event(event):
    """Розбір події S3 у прості значення (формат події знає лише ця функція)."""
    refs = []
    for r in event.get("Records", []):
        o = r["s3"]["object"]
        refs.append({
            "bucket": r["s3"]["bucket"]["name"],
            "key": urllib.parse.unquote_plus(o["key"]),
            "version": o.get("versionId") or o.get("eTag", ""),
            "size": o.get("size", 0),
            "time": r.get("eventTime", ""),
        })
    return refs


def count_categories(records):
    counts = {}
    for rec in records:
        if not isinstance(rec, dict):
            continue
        cat = rec.get("category")
        if cat is not None:
            counts[str(cat)] = counts.get(str(cat), 0) + 1
    return counts


def is_new(idem_key):
    now = int(time.time())
    try:
        table.put_item(
            Item={"PK": f"IDEMP#{idem_key}", "processedAt": now, "ttl": now + 3 * 86400},
            ConditionExpression="attribute_not_exists(PK)")
        return True
    except ClientError as e:
        if e.response["Error"]["Code"] != "ConditionalCheckFailedException":
            raise
        return False


def add_counts(counts):
    now = int(time.time())
    for cat, n in counts.items():
        table.update_item(
            Key={"PK": "STAT#category_count"},
            UpdateExpression="ADD #c :n SET updatedAt = :now",
            ExpressionAttributeNames={"#c": cat},
            ExpressionAttributeValues={":n": n, ":now": now})


def add_counts_naive(counts):
    """Лише для експерименту: read-modify-write (втрачає оновлення)."""
    now = int(time.time())
    item = table.get_item(Key={"PK": "STAT#category_count"}).get(
        "Item", {"PK": "STAT#category_count"})
    time.sleep(1)
    for cat, n in counts.items():
        item[cat] = int(item.get(cat, 0)) + n
    item["updatedAt"] = now
    table.put_item(Item=item)


def lambda_handler(event, context):
    print(json.dumps({"level": "INFO", "msg": "event", "event": event}))
    for ref in parse_event(event):
        body = s3.get_object(Bucket=ref["bucket"], Key=ref["key"])["Body"].read()
        records = json.loads(body)  # зламаний JSON впаде тут, до маркера
        if not isinstance(records, list):
            raise ValueError("Очікувався JSON-масив")
        idem_key = f'{ref["bucket"]}/{ref["key"]}#{ref["version"]}'
        if not is_new(idem_key):
            print(json.dumps({"level": "INFO", "msg": "duplicate, skipped", "key": idem_key}))
            continue
        counts = count_categories(records)
        (add_counts if MODE == "atomic" else add_counts_naive)(counts)
