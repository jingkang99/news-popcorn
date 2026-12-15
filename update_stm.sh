#!/bin/bash

# send news to LLM for sentiment
node --env-file=env sentiment.mjs

# import result to DB
bash import_sql.sh
