package main

import (
	"errors"
	"net/http"
	"time"
)

// A pane, clipboard or queued operation can outlive the listing cache.
// Pin only already-issued, live versions. A lease never creates a snapshot,
// reopens a path, or replaces the identity checks at the point of use.
const (
	referenceLeaseLimit   = 128
	referenceVersionLimit = 256 << 10
	referenceLeaseTTL     = 10 * time.Minute
	referenceLeaseChunk   = 16 << 10
)

type referenceLease struct {
	owner    transferOwner
	expires  time.Time
	versions []string
	// Only transfer selections may retain conflict plans. Listings don't
	// need the extra membership index.
	selection map[string]bool
}

type referencePin struct {
	count    int
	detached bool
}

type referenceLeases struct {
	active map[string]*referenceLease
	pins   map[string]referencePin
	count  int
}

// All helpers below except transferLease and transferPlanLive run under mu.
func (b *fileBrowser) releaseReferenceLease(id string, l *referenceLease) {
	s := &b.referenceLeases
	delete(s.active, id)
	s.count -= len(l.versions)
	for _, key := range l.versions {
		pin := s.pins[key]
		if pin.count--; pin.count > 0 {
			s.pins[key] = pin
		} else {
			delete(s.pins, key)
			if pin.detached {
				delete(b.references, key)
			}
		}
	}
	if s.count == 0 {
		s.pins = nil
	}
}

func (b *fileBrowser) pruneReferenceLeases(now time.Time) {
	for id, l := range b.referenceLeases.active {
		if !now.Before(l.expires) {
			b.releaseReferenceLease(id, l)
		}
	}
}

func (b *fileBrowser) referenceBatch(first string, now time.Time) []string {
	for _, q := range []*browserReferenceQueue{&b.pageReferences, &b.largeReferences} {
		for i := len(q.batches) - 1; i >= 0; i-- {
			if keys := q.batches[i].versions; len(keys) > 0 && keys[0] == first && now.Sub(q.batches[i].at) <= 15*time.Minute {
				return keys
			}
		}
	}
	return nil
}

type referenceLeaseRequest struct {
	Batch, Append            string
	Versions, Renew, Release []string
}

func (b *fileBrowser) updateReferenceLease(owner transferOwner, req referenceLeaseRequest, now time.Time) string {
	s := &b.referenceLeases
	b.pruneReferenceLeases(now)
	for _, id := range req.Release {
		if l := s.active[id]; l != nil && l.owner == owner {
			b.releaseReferenceLease(id, l)
		}
	}
	renewed := make(map[string]bool, len(req.Renew))
	for _, id := range req.Renew {
		if l := s.active[id]; !renewed[id] && l != nil && l.owner == owner {
			renewed[id] = true
			l.expires = now.Add(referenceLeaseTTL)
			for _, key := range l.versions {
				ref, ok := b.references[key]
				if !ok || owner.user != ref.leaseOwner || now.Sub(ref.At) > 15*time.Minute {
					continue
				}
				ref.At = now
				b.references[key] = ref
			}
		}
	}
	keys := req.Versions
	if req.Batch != "" {
		keys = b.referenceBatch(req.Batch, now)
	}
	if len(keys) == 0 || s.count+len(keys) > referenceVersionLimit {
		return ""
	}
	id := req.Append
	l := s.active[id]
	if id == "" {
		if len(s.active) >= referenceLeaseLimit {
			return ""
		}
		id = randomID()
		l = &referenceLease{owner: owner, expires: now.Add(referenceLeaseTTL), versions: make([]string, 0, len(keys))}
		if req.Batch == "" {
			l.selection = make(map[string]bool, len(keys))
		}
	} else if l == nil || l.owner != owner || l.selection == nil {
		return ""
	}
	if s.active == nil {
		s.active = make(map[string]*referenceLease)
	}
	if s.pins == nil {
		s.pins = make(map[string]referencePin, len(keys))
	}
	for _, key := range keys {
		ref, ok := b.references[key]
		if !ok || !owner.local || ref.leaseOwner != owner.user || ref.Ref == nil || now.Sub(ref.At) > 15*time.Minute || l.selection[key] {
			continue
		}
		if l.selection != nil {
			l.selection[key] = true
		}
		l.versions = append(l.versions, key)
		ref.At = now
		b.references[key] = ref
		pin := s.pins[key]
		pin.count++
		s.pins[key] = pin
		s.count++
	}
	if len(l.versions) == 0 {
		return ""
	}
	s.active[id] = l
	return id
}

// Never wait for operations here. A paused transfer holds that lock, and
// must not block renewals from its own window or queued work in another pane.
func (b *fileBrowser) transferLease(w http.ResponseWriter, r *http.Request) {
	var req referenceLeaseRequest
	if !decodeTransferRequest(r, &req) || len(req.Versions) > referenceLeaseChunk ||
		len(req.Renew)+len(req.Release) > referenceLeaseLimit ||
		req.Batch != "" && (req.Append != "" || req.Versions != nil) {
		fail(w, errors.New("传输参数无效"))
		return
	}
	b.mu.Lock()
	id := b.updateReferenceLease(b.transferOwner(r, true), req, time.Now())
	b.mu.Unlock()
	send(w, map[string]string{"ID": id})
}

func (b *fileBrowser) transferPlanLive(p *transferPlan, now time.Time) bool {
	if now.Before(p.expires) {
		return true
	}
	if p.lease == "" {
		return false
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	l := b.referenceLeases.active[p.lease]
	return l != nil && l.owner == p.owner && now.Before(l.expires) && l.selection[p.item.Version]
}
