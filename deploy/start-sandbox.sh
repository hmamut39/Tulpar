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

# Proof, as the user that will run the checks: the internet must be out of reach, by address and by name, or this
# machine does not serve.
for target in https://1.1.1.1 https://[2606:4700:4700::1111] https://example.com; do
  if setpriv --reuid=node --regid=node --init-groups curl -s -m 2 -o /dev/null "$target"; then
    echo "sandbox: $target is reachable; refusing to serve"
    exit 1
  fi
done
echo "sandbox: the internet is out of reach"

# And Tulpar's own build machines must be in reach: said in the log, in the background (a stopped one takes a while
# to start), so the sandbox serves at once.
(for var in TULPAR_COMPOSE_BUILDER TULPAR_JAVA_RUNNER TULPAR_DOTNET_RUNNER; do
  url=$(printenv "$var" || true)
  [ -n "$url" ] || continue
  code=$(setpriv --reuid=node --regid=node --init-groups curl -s -m 20 -o /dev/null -w "%{http_code}" "$url/healthz" || true)
  echo "sandbox: $var $url answered ${code:-nothing}"
done) &

export HOME=/home/node
exec setpriv --reuid=node --regid=node --init-groups node deploy/adapter-runner.ts
