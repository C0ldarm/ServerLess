"""Тести без хмари: boto3 підміняється заглушками, мережа не використовується.

Запуск:  python -m unittest -v
"""
import io
import json
import os
import sys
import types
import unittest

os.environ.setdefault("TABLE_NAME", "test-table")
os.environ.setdefault("AWS_DEFAULT_REGION", "us-east-1")

try:  # справжній boto3, якщо встановлений
    import boto3  # noqa: F401
    from botocore.exceptions import ClientError
except ImportError:  # інакше мінімальні заглушки
    class ClientError(Exception):
        def __init__(self, error_response, operation_name):
            super().__init__(str(error_response))
            self.response = error_response
            self.operation_name = operation_name

    fake_boto3 = types.ModuleType("boto3")
    fake_boto3.client = lambda *a, **k: object()
    fake_boto3.resource = lambda *a, **k: types.SimpleNamespace(Table=lambda name: object())
    fake_botocore = types.ModuleType("botocore")
    fake_exceptions = types.ModuleType("botocore.exceptions")
    fake_exceptions.ClientError = ClientError
    sys.modules["boto3"] = fake_boto3
    sys.modules["botocore"] = fake_botocore
    sys.modules["botocore.exceptions"] = fake_exceptions

import lambda_function as lf  # noqa: E402


def s3_event(*keys, bucket="my-bucket", etag="etag1", version=None):
    records = []
    for key in keys:
        obj = {"key": key, "size": 106, "eTag": etag}
        if version:
            obj["versionId"] = version
        records.append({"eventTime": "2026-12-03T14:59:25.309Z",
                        "s3": {"bucket": {"name": bucket}, "object": obj}})
    return {"Records": records}


class FakeTable:
    """Імітує потрібну поведінку DynamoDB: умовний запис і виклики update_item."""

    def __init__(self):
        self.items = {}
        self.updates = []

    def put_item(self, Item, ConditionExpression=None):
        if ConditionExpression == "attribute_not_exists(PK)" and Item["PK"] in self.items:
            raise ClientError({"Error": {"Code": "ConditionalCheckFailedException"}}, "PutItem")
        self.items[Item["PK"]] = Item

    def update_item(self, **kwargs):
        self.updates.append(kwargs)


class FakeS3:
    def __init__(self, body):
        self.body = body

    def get_object(self, Bucket, Key):
        return {"Body": io.BytesIO(self.body)}


class ParseEventTests(unittest.TestCase):
    def test_single_record(self):
        refs = lf.parse_event(s3_event("incoming/a.json"))
        self.assertEqual(len(refs), 1)
        self.assertEqual(refs[0]["bucket"], "my-bucket")
        self.assertEqual(refs[0]["key"], "incoming/a.json")
        self.assertEqual(refs[0]["version"], "etag1")
        self.assertEqual(refs[0]["size"], 106)

    def test_multiple_records_are_all_parsed(self):
        refs = lf.parse_event(s3_event("incoming/a.json", "incoming/b.json"))
        self.assertEqual([r["key"] for r in refs], ["incoming/a.json", "incoming/b.json"])

    def test_key_is_url_decoded(self):
        refs = lf.parse_event(s3_event("incoming/my+file%D1%96.json"))
        self.assertEqual(refs[0]["key"], "incoming/my fileі.json")

    def test_version_id_has_priority_over_etag(self):
        refs = lf.parse_event(s3_event("incoming/a.json", version="v123"))
        self.assertEqual(refs[0]["version"], "v123")

    def test_event_without_records(self):
        self.assertEqual(lf.parse_event({}), [])


class CountCategoriesTests(unittest.TestCase):
    def test_example_from_task(self):
        data = [{"id": "1", "category": "A"}, {"id": "2", "category": "B"},
                {"id": "3", "category": "A"}]
        self.assertEqual(lf.count_categories(data), {"A": 2, "B": 1})

    def test_unknown_categories(self):
        data = [{"id": "1", "category": "zeta"}, {"id": "2", "category": "Привіт"}]
        self.assertEqual(lf.count_categories(data), {"zeta": 1, "Привіт": 1})

    def test_empty_list(self):
        self.assertEqual(lf.count_categories([]), {})

    def test_records_without_category_or_not_dict_are_skipped(self):
        data = [{"id": "1"}, "text", 5, {"id": "2", "category": "A"}]
        self.assertEqual(lf.count_categories(data), {"A": 1})


class IdempotencyTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeTable()
        lf.table = self.fake

    def test_first_call_is_new_second_is_duplicate(self):
        self.assertTrue(lf.is_new("bucket/incoming/a.json#etag1"))
        self.assertFalse(lf.is_new("bucket/incoming/a.json#etag1"))

    def test_marker_has_ttl(self):
        lf.is_new("k")
        item = self.fake.items["IDEMP#k"]
        self.assertGreater(item["ttl"], item["processedAt"])

    def test_other_version_is_a_new_event(self):
        self.assertTrue(lf.is_new("bucket/incoming/a.json#etag1"))
        self.assertTrue(lf.is_new("bucket/incoming/a.json#etag2"))

    def test_other_errors_are_not_swallowed(self):
        class Broken(FakeTable):
            def put_item(self, Item, ConditionExpression=None):
                raise ClientError({"Error": {"Code": "ProvisionedThroughputExceededException"}}, "PutItem")
        lf.table = Broken()
        with self.assertRaises(ClientError):
            lf.is_new("k")


class AddCountsTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeTable()
        lf.table = self.fake

    def test_one_atomic_add_per_category(self):
        lf.add_counts({"A": 2, "B": 1})
        self.assertEqual(len(self.fake.updates), 2)
        for upd in self.fake.updates:
            self.assertEqual(upd["Key"], {"PK": "STAT#category_count"})
            self.assertIn("ADD #c :n", upd["UpdateExpression"])
            self.assertEqual(list(upd["ExpressionAttributeNames"]), ["#c"])

    def test_category_names_go_through_expression_attribute_names(self):
        lf.add_counts({"new-category": 3})
        upd = self.fake.updates[0]
        self.assertEqual(upd["ExpressionAttributeNames"], {"#c": "new-category"})
        self.assertEqual(upd["ExpressionAttributeValues"][":n"], 3)
        self.assertNotIn("new-category", upd["UpdateExpression"])


class HandlerTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeTable()
        lf.table = self.fake
        lf.MODE = "atomic"

    def run_handler(self, body, event=None):
        lf.s3 = FakeS3(body)
        return lf.lambda_handler(event or s3_event("incoming/a.json"), None)

    def test_valid_file_updates_counters(self):
        body = json.dumps([{"id": "1", "category": "A"}, {"id": "2", "category": "B"},
                           {"id": "3", "category": "A"}]).encode()
        self.run_handler(body)
        added = {u["ExpressionAttributeNames"]["#c"]: u["ExpressionAttributeValues"][":n"]
                 for u in self.fake.updates}
        self.assertEqual(added, {"A": 2, "B": 1})

    def test_second_delivery_of_same_event_does_not_change_counters(self):
        body = json.dumps([{"id": "1", "category": "A"}]).encode()
        self.run_handler(body)
        updates_after_first = len(self.fake.updates)
        self.run_handler(body)
        self.assertEqual(len(self.fake.updates), updates_after_first)

    def test_multiple_records_in_one_event(self):
        body = json.dumps([{"id": "1", "category": "A"}]).encode()
        self.run_handler(body, s3_event("incoming/a.json", "incoming/b.json"))
        total = sum(u["ExpressionAttributeValues"][":n"] for u in self.fake.updates)
        self.assertEqual(total, 2)

    def test_broken_json_raises_and_leaves_no_marker(self):
        with self.assertRaises(json.JSONDecodeError):
            self.run_handler("{ це не json".encode())
        self.assertEqual(self.fake.items, {})
        self.assertEqual(self.fake.updates, [])

    def test_non_array_json_raises(self):
        with self.assertRaises(ValueError):
            self.run_handler(b'{"id": "1"}')


if __name__ == "__main__":
    unittest.main(verbosity=2)
