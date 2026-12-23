#!/bin/bash

# check new news headline and sentiment 

SQLFL="${1:-_ss1.sql}"
SQLDB="${SQLDB:-/opt/trailbase/traildepot/data/main.db}"

# get news from thestreet.com, sql created
cd ${{ROOT_SENTIMENT}
node save_strt.mjs

#import news to DB
sqlite3 ${SQLDB} < ${SQLFL}

cd ${ROOT_STOCKNEWS}

# send news to LLM for sentiment
node --env-file=env.local analyzehl.mjs

# import result to DB
bash import_sql.sh
