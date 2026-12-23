#!/bin/bash
# 
# bash exportnews.sh tick "tick is not null";sort _news_cols.csv | uniq -c | sort -n | tail -n 20

RED='\e[31m'
YLW='\033[0;33m'
BLU='\033[0;34m'
GRN='\033[0;32m'
BCY='\033[1;36m'
CYA='\033[0;36m'
NCL='\e[0m'

CONDT="${1:-news}"

SQLDB="${SQLDB:-/opt/trailbase/traildepot/data/main.db}"
EXCSV="_newsdumpt.csv"
EXSQL="SELECT idns, news FROM newsdepot"
POVSN="SELECT printf('%13s', baro) || ' ' || count(1) || ' ' || ROUND(COUNT(1)*100.0 / SUM(COUNT(*)) OVER (), 2)|| '%' P_N_Ratio FROM newsdepot WHERE baro IS NOT NULL group by baro order by baro DESC"
GROUP="SELECT printf('%13s', pubs) || ' ' || count(1) as C  FROM newsdepot GROUP BY pubs ORDER BY C"
BARON="SELECT COUNT(1) FROM newsdepot WHERE BARO is NULL"
TOTAL="SELECT COUNT(1) FROM newsdepot "

echo -e "${BLU}News Sentiment${NCL}"
sqlite3 ${SQLDB} "${POVSN}"
echo

ADD=`sqlite3 ${SQLDB} "${BARON}"`
echo -e "${BLU}News Added: ${NCL}${ADD}"

ALL=`sqlite3 ${SQLDB} "${TOTAL}"`
echo -e "${BLU}News Total: ${NCL}${ALL}"
echo

echo -e "${BLU}News Source${NCL}"
sqlite3 ${SQLDB} "${GROUP}" | sort -k2,2n |tail -n 10
echo

echo -e "${BLU}News Count${NCL}"
bash exportnews.sh tick "tick is not null"&>/dev/null; sort _news_cols.csv  | uniq -c | sort -nr | head  -n 100 | awk '{printf "\"%4d %-5s\"\n", $1, $2 }' | pr -5 -t -l 30  | sed 's/"//g'
