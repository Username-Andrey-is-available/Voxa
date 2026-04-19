#!/bin/sh
set -eu

: "${TURN_SECRET:?TURN_SECRET is required}"
: "${TURN_EXTERNAL_IP:?TURN_EXTERNAL_IP is required}"
: "${TURN_MIN_PORT:=49160}"
: "${TURN_MAX_PORT:=49200}"

TURN_REALM="${TURN_REALM:-${DOMAIN:-}}"
: "${TURN_REALM:?TURN_REALM or DOMAIN is required}"

sed \
  -e "s|__TURN_REALM__|${TURN_REALM}|g" \
  -e "s|__TURN_SECRET__|${TURN_SECRET}|g" \
  -e "s|__TURN_EXTERNAL_IP__|${TURN_EXTERNAL_IP}|g" \
  -e "s|__TURN_MIN_PORT__|${TURN_MIN_PORT}|g" \
  -e "s|__TURN_MAX_PORT__|${TURN_MAX_PORT}|g" \
  /etc/coturn/turnserver.conf.template > /tmp/turnserver.conf

exec turnserver -c /tmp/turnserver.conf
