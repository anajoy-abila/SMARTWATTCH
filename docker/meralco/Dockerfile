FROM ghcr.io/rairulyle/meralco-ph:latest

# SmartWattch patch: MERALCO moved its monthly residential bills PDF from S3
# to www.meralco.com.ph/uploads/documents/. Only the PDF download step changes.
# parser.original.py is the unmodified file copied from the official image.
COPY parser.py /app/src/parser.py
