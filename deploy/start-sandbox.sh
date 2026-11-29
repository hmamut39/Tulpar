#!/bin/sh
# Entry point of the sandbox machine (fly.sandbox.toml): the server's image, with no secrets and no volume, where
# every build, render and test runs (deploy/adapter-runner.ts). As root, only long enough to shut the way out:
# outgoing connections are dropped except to this machine itself and to Tulpar's private build machines (the Compose
# builder and the Java and .NET runners, by address: there is no DNS either). Then it serves as "node". If the
# firewall cannot be set, it does not serve.
set -eu
cd /app

allow=""
for var in TULPAR_COMPOSE_BUILDER TULPAR_JAVA_RUNNER TULPAR_DOTNET_RUNNER; do
  url=$(printenv "$var" || true)
  [ -n "$url" ] || continue
  host=$(echo "$url" | sed -E 's#^[a-z]+://\[?([^]/:]+)\]?.*#\1#')
  ip=$(getent ahostsv6 "$host" | awk 'NR==1 { print $1 }')
  if [ -z "$ip" ]; then echo "sandbox: cannot resolve $host"; continue; fi
  # Adapters reach it by address, so nothing here needs a name server.
  export "$var=$(echo "$url" | sed -E "s#^([a-z]+://)[^/]+#\1[$ip]#")"
  allow="$allow $ip"
done

for tool in iptables ip6tables; do
  $tool -A OUTPUT -o lo -j ACCEPT
  $tool -A OUTPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT
done
for ip in $allow; do ip6tables -A OUTPUT -d "$ip" -p tcp -j ACCEPT; done
iptables -P OUTPUT DROP
ip6tables -P OUTPUT DROP
echo "sandbox: outgoing connections blocked (allowed: lo${allow:+,$allow})"

export HOME=/home/node
exec setpriv --reuid=node --regid=node --init-groups node deploy/adapter-runner.ts
