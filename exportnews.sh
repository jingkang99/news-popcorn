#!/bin/bash
# bash exportnews.sh idns,baro,tick,news "baro is not null"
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

if [[ -n "$1" ]]; then
	if [[ "$1" == *"all"* ]]; then
		EXCSV="_news_full.csv"
		EXSQL="SELECT * FROM newsdepot"
	else
		EXCSV="_news_cols.csv"
		EXSQL="SELECT $1 FROM newsdepot"
	fi
fi

if [[ -n "$2" ]]; then
	EXSQL="${EXSQL} WHERE $2"
fi

# dump not processed news
if [[ $# -eq 0 ]]; then
	EXSQL='SELECT idns,news FROM newsdepot WHERE baro is null'
	EXCSV='_newsdumpt.csv'
fi

[[ -f ${EXCSV} ]] && rm -rf ${EXCSV}

echo -e "${BLU}export news $(date)${NCL}\n"
sqlite3 -header -csv ${SQLDB} "${EXSQL}" > ${EXCSV}
echo -e "news dumped:" `wc -l ${EXCSV}`
echo -e "${EXSQL}"
