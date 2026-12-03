#!/usr/bin/env bash
# Видаляє всі ресурси лабораторної роботи 4.
# Запуск (CloudShell або термінал з налаштованим AWS CLI):  bash cleanup.sh
set -u

REGION="us-east-1"
BUCKET="bucketbucket-520550824761-us-east-1-an"
TABLE="lab4-table"
FUNCTION="lab4-ingest"
QUEUE="lab4-dlq"
ROLE="lab4-ingest-role-xnxioutx"
ALARMS=("lab4-ingest-errors" "lab4-dlq-not-empty")

echo "== 1. Бакет S3: очищення і видалення"
aws s3 rm "s3://$BUCKET" --recursive --region "$REGION"
aws s3api delete-bucket --bucket "$BUCKET" --region "$REGION"

echo "== 2. Таблиця DynamoDB"
aws dynamodb delete-table --table-name "$TABLE" --region "$REGION" >/dev/null

echo "== 3. Черга збоїв SQS"
QUEUE_URL=$(aws sqs get-queue-url --queue-name "$QUEUE" --region "$REGION" --query QueueUrl --output text 2>/dev/null)
if [ -n "${QUEUE_URL:-}" ] && [ "$QUEUE_URL" != "None" ]; then
  aws sqs purge-queue --queue-url "$QUEUE_URL" --region "$REGION" 2>/dev/null
  aws sqs delete-queue --queue-url "$QUEUE_URL" --region "$REGION"
fi

echo "== 4. Алярми CloudWatch"
aws cloudwatch delete-alarms --alarm-names "${ALARMS[@]}" --region "$REGION"

echo "== 5. Функція Lambda"
aws lambda delete-function --function-name "$FUNCTION" --region "$REGION"

echo "== 6. Політики і роль IAM"
for ARN in $(aws iam list-attached-role-policies --role-name "$ROLE" --query 'AttachedPolicies[].PolicyArn' --output text); do
  aws iam detach-role-policy --role-name "$ROLE" --policy-arn "$ARN"
  # керовані політики AWS (arn:aws:iam::aws:policy/...) не видаляємо, власні — видаляємо
  case "$ARN" in
    arn:aws:iam::aws:policy/*) ;;
    *) aws iam delete-policy --policy-arn "$ARN" ;;
  esac
done
aws iam delete-role --role-name "$ROLE"

echo "== 7. Групи логів CloudWatch Logs"
aws logs delete-log-group --log-group-name "/aws/lambda/$FUNCTION" --region "$REGION"

echo "Готово."
