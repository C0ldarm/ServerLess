"""Генерація тестових файлів для експериментів.

Створює в поточній папці файли для експерименту з п'ятьма одночасними
завантаженнями (кожен додає A = 2, B = 1) і один зламаний файл для
експерименту зі збоєм.

Запуск:  python gen_files.py [префікс_назви]
Приклад: python gen_files.py atomic   ->  atomic_1.json ... atomic_5.json
Нові файли треба називати по-новому, бо ідемпотентність пропускає
повторне завантаження файла з тією самою назвою і тим самим вмістом.
"""
import json
import sys

prefix = sys.argv[1] if len(sys.argv) > 1 else "test"

data = [{"id": "1", "category": "A"},
        {"id": "2", "category": "B"},
        {"id": "3", "category": "A"}]

for i in range(1, 6):
    with open(f"{prefix}_{i}.json", "w", encoding="utf-8") as f:
        json.dump(data, f)

with open(f"{prefix}_bad.json", "w", encoding="utf-8") as f:
    f.write("{ це не json")

print(f"Створено {prefix}_1.json ... {prefix}_5.json та {prefix}_bad.json")
