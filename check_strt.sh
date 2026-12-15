#!/bin/bash

# check new news headline and sentiment 

SQLFL="${1:-_ss3.sql}"
SQLDB=/opt/trailbase/traildepot/data/main.db

# get news from thestreet.com, sql created
cd /root/quant/market-sentiment
node save_strt.mjs

#import news to DB
sqlite3 ${SQLDB} < ${SQLFL}

cd /root/quant/news-popcorn

# export news without sentiment
# bash exportnews.sh

# send news to LLM for sentiment
node --env-file=env sentiment.mjs

# import result to DB
bash import_sql.sh
