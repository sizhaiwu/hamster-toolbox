package main

import (
	"context"
	"errors"
	"sync"
	"time"

	"golang.org/x/crypto/ssh"
)

type dockerConnectAuth struct {
	mu      sync.Mutex
	Owner   string
	Started time.Time
	cancel  context.CancelFunc
	Prompt  *sshAuthPrompt
	answers chan []string
	Done    bool
	Error   string
	Result  any
}

func (m *dockerManager) startConnection(owner string, q dockerRequest) (string, error) {
	release, err := m.beginActivity()
	if err != nil {
		return "", err
	}
	defer release()
	m.mu.Lock()
	if m.auth == nil {
		m.auth = map[string]*dockerConnectAuth{}
	}
	for id, a := range m.auth {
		a.mu.Lock()
		expired := time.Since(a.Started) > 5*time.Minute && a.Done
		a.mu.Unlock()
		if expired {
			delete(m.auth, id)
		}
	}
	if m.closed || len(m.auth) >= 32 {
		m.mu.Unlock()
		return "", errors.New("连接请求过多，请稍后重试")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	a := &dockerConnectAuth{Owner: owner, Started: time.Now(), cancel: cancel, answers: make(chan []string, 1)}
	id := randomID()
	m.auth[id] = a
	m.mu.Unlock()
	challenge := ssh.KeyboardInteractiveChallenge(func(user, instruction string, questions []string, echo []bool) ([]string, error) {
		if len(questions) > 10 || len(echo) != len(questions) || len(instruction) > 8192 {
			return nil, errors.New("SSH 验证请求超出范围")
		}
		for _, question := range questions {
			if len(question) > 4096 {
				return nil, errors.New("SSH 验证问题过长")
			}
		}
		prompt := &sshAuthPrompt{ID: randomID(), Title: user, Instruction: instruction, Questions: append([]string{}, questions...), Echo: append([]bool{}, echo...)}
		a.mu.Lock()
		a.Prompt = prompt
		a.mu.Unlock()
		defer func() { a.mu.Lock(); a.Prompt = nil; a.mu.Unlock() }()
		select {
		case answers := <-a.answers:
			return answers, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	})
	ctx = context.WithValue(ctx, sshChallengeKey{}, challenge)
	go func() {
		defer cancel()
		e, err := m.engine(owner, q.HostID)
		if err == nil {
			probe, stop := context.WithTimeout(ctx, 5*time.Second)
			err = e.json(probe, "GET", "/info", nil, new(map[string]any), true)
			stop()
		}
		if err != nil {
			e, err = m.connect(ctx, owner, q.HostID, q.Profile)
		}
		var result any
		if err == nil {
			var info map[string]any
			err = e.json(ctx, "GET", "/info", nil, &info, true)
			if err == nil {
				m.resolveSetup(owner, q.HostID)
				result = map[string]any{"Version": e.version, "OS": e.os, "Info": info}
			}
		}
		a.mu.Lock()
		a.Done = true
		a.Prompt = nil
		a.Result = result
		if err != nil {
			a.Error = err.Error()
		}
		a.mu.Unlock()
	}()
	return id, nil
}
func (m *dockerManager) connectionAuth(owner, id string) (*dockerConnectAuth, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	a := m.auth[id]
	if a == nil || a.Owner != owner {
		return nil, errors.New("连接请求不存在或无权访问")
	}
	return a, nil
}
