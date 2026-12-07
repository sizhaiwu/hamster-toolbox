package main

import "net"

type dockerAppEndpoint struct {
	Bind         string
	Port, Target int
}

func dockerLoopbackBind(bind string) bool {
	ip := net.ParseIP(bind)
	return ip != nil && ip.IsLoopback()
}

// Follow the daemon's live bindings, not stale installation form values.
// Ambiguous mappings must not produce a link to an unrelated backend service.
func dockerChooseAppEndpoint(all []dockerAppEndpoint, target, previous int) (dockerAppEndpoint, bool) {
	choices := []dockerAppEndpoint{}
	for _, p := range all {
		if (target > 0 && p.Target == target) || (target == 0 && p.Port == previous) {
			choices = append(choices, p)
		}
	}
	if len(choices) == 0 {
		return dockerAppEndpoint{}, false
	}
	chosen := choices[0]
	for _, p := range choices {
		if p.Port == previous {
			chosen = p
			break
		}
	}
	for _, p := range choices {
		if p.Port != chosen.Port && chosen.Port != previous {
			return dockerAppEndpoint{}, false
		}
		// Prefer IPv4 wildcard over the equivalent IPv6 wildcard; for the same
		// published port prefer loopback to avoid advertising unintended access.
		if p.Port == chosen.Port && (dockerLoopbackBind(p.Bind) || (chosen.Bind == "::" && p.Bind == "0.0.0.0")) {
			chosen = p
		}
	}
	return chosen, true
}
