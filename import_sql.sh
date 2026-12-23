#!/bin/bash

RED='\e[31m'
YLW='\033[0;33m'
BLU='\033[0;34m'
GRN='\033[0;32m'
BCY='\033[1;36m'
CYA='\033[0;36m'
NCL='\e[0m'

SQLFL="${1:-_newsupdat.sql}"
SQLDB="${SQLDB:-/opt/trailbase/traildepot/data/main.db}"
POVSN="SELECT printf('%13s', baro) || ' ' || count(1) || ' ' || ROUND(COUNT(1)*100.0 / SUM(COUNT(*)) OVER (), 2)|| '%' P_N_Ratio FROM newsdepot WHERE baro IS NOT NULL group by baro order by baro DESC"

echo -e "${BLU}stats $(date)${NCL}\n"
sqlite3 ${SQLDB} "${POVSN}"
echo

[[ -f ${SQLFL} ]] || exit 2

echo -e "${YLW}import sql ${SQLFL}${NCL}\n"
sqlite3 ${SQLDB} <  ${SQLFL}

echo -e "${BLU}stats $(date)${NCL}\n"
sqlite3 ${SQLDB} "${POVSN}"
echo
