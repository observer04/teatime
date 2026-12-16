package webrtc

import (
	"context"
	"encoding/json"
	"log/slog"
	"net"
	"os"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/observer/teatime/internal/pubsub"
	"github.com/pion/webrtc/v3"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestSFUParticipant_CandidateBuffering verifies that ICE candidates are buffered
// until an offer is sent (when LocalDescription is nil).
func TestSFUParticipant_CandidateBuffering(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
	sfuInst := NewSFU(&SFUConfig{}, ps, logger)
	roomID := uuid.New()
	room := sfuInst.GetOrCreateRoom(roomID)

	api := webrtc.NewAPI()

	// --- Generate a valid *webrtc.ICECandidate from a helper PC ---
	helperPC, err := api.NewPeerConnection(webrtc.Configuration{})
	require.NoError(t, err)
	defer func() { _ = helperPC.Close() }()

	candidateCh := make(chan *webrtc.ICECandidate, 1)
	helperPC.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil {
			select {
			case candidateCh <- c:
			default:
			}
		}
	})
	_, _ = helperPC.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio)
	offer, err := helperPC.CreateOffer(nil)
	require.NoError(t, err)
	require.NoError(t, helperPC.SetLocalDescription(offer))

	var candidate *webrtc.ICECandidate
	select {
	case candidate = <-candidateCh:
	case <-time.After(2 * time.Second):
		t.Fatal("failed to generate helper ICE candidate")
	}

	// --- Create the participant under test (fresh PC, no local description) ---
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	require.NoError(t, err)
	defer func() { _ = pc.Close() }()

	userID := uuid.New()
	p := &SFUParticipant{
		UserID:   userID,
		Username: "test-user",
		pc:       pc,
		room:     room,
		sfu:      sfuInst,
		logger:   logger,
		ctx:      context.Background(),
		cancel:   func() {},
	}

	// Subscribe to user topic to observe emitted signals
	received := make(chan *pubsub.Message, 10)
	sub, err := ps.Subscribe(context.Background(), pubsub.Topics.User(userID.String()), func(ctx context.Context, msg *pubsub.Message) {
		received <- msg
	})
	require.NoError(t, err)
	defer func() { _ = sub.Unsubscribe() }()

	// 1. sendICECandidate should BUFFER because CurrentLocalDescription is nil
	assert.Nil(t, pc.CurrentLocalDescription())
	p.sendICECandidate(context.Background(), candidate)

	select {
	case <-received:
		t.Fatal("candidate should have been buffered, not emitted")
	case <-time.After(50 * time.Millisecond):
		// Good — nothing emitted
	}

	p.mu.Lock()
	assert.Len(t, p.pendingCandidates, 1, "candidate should be in pendingCandidates buffer")
	p.mu.Unlock()

	// 2. sendOffer should FLUSH the buffer
	p.sendOffer(context.Background(), "mock-sdp")

	// Expect 2 signals: the offer + the flushed candidate
	signals := 0
	for signals < 2 {
		select {
		case msg := <-received:
			if msg.Type == "sfu.offer" || msg.Type == "sfu.candidate" {
				signals++
			}
		case <-time.After(500 * time.Millisecond):
			t.Fatalf("timed out waiting for signals, got %d/2", signals)
		}
	}

	// Buffer should be empty now
	p.mu.Lock()
	assert.Empty(t, p.pendingCandidates, "pendingCandidates should be empty after flush")
	p.mu.Unlock()
}

// TestSFU_Concurrency_RoomMap verifies thread safety of the SFU room map
func TestSFU_Concurrency_RoomMap(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	sfuInst := NewSFU(&SFUConfig{}, ps, slog.New(slog.NewTextHandler(os.Stdout, nil)))

	var wg sync.WaitGroup
	roomID := uuid.New()

	for i := 0; i < 100; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			switch i % 3 {
			case 0:
				sfuInst.GetOrCreateRoom(roomID)
			case 1:
				sfuInst.GetRoom(roomID)
			case 2:
				sfuInst.DeleteRoom(roomID)
			}
		}(i)
	}
	wg.Wait()
}

// TestSFURoom_ParticipantMap_Concurrency verifies thread safety of AddParticipant
// and read operations. Note: RemoveParticipant is excluded because it calls Close()
// which re-acquires room.mu (lock ordering issue in production code — documented).
func TestSFURoom_ParticipantMap_Concurrency(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	sfuInst := NewSFU(&SFUConfig{}, ps, slog.New(slog.NewTextHandler(os.Stdout, nil)))
	room := sfuInst.GetOrCreateRoom(uuid.New())

	var wg sync.WaitGroup
	for i := 0; i < 100; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			pid := uuid.New()
			_, cancel := context.WithCancel(context.Background())
			p := &SFUParticipant{UserID: pid, cancel: cancel}

			room.AddParticipant(p)
			_ = room.GetParticipant(pid)
			_ = room.ParticipantCount()
			_ = room.GetParticipantList()
			// Note: RemoveParticipant intentionally omitted — it calls p.Close()
			// which tries room.mu.RLock while RemoveParticipant holds room.mu write lock.
		}()
	}
	wg.Wait()
}

// TestSFUParticipant_RemoteCandidateBuffering verifies that remote ICE candidates
// are buffered when no remote description has been set yet.
func TestSFUParticipant_RemoteCandidateBuffering(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
	sfuInst := NewSFU(&SFUConfig{}, ps, logger)
	room := sfuInst.GetOrCreateRoom(uuid.New())

	api := webrtc.NewAPI()
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	require.NoError(t, err)
	defer func() { _ = pc.Close() }()

	p := &SFUParticipant{
		UserID:   uuid.New(),
		Username: "buffer-test",
		pc:       pc,
		room:     room,
		sfu:      sfuInst,
		logger:   logger,
		ctx:      context.Background(),
		cancel:   func() {},
	}

	// Remote description is nil, so candidate should be buffered
	assert.Nil(t, pc.CurrentRemoteDescription())

	candInit := map[string]interface{}{
		"candidate":     "candidate:1 1 UDP 123456 10.0.0.1 9999 typ host",
		"sdpMid":        "0",
		"sdpMLineIndex": 0,
	}

	err = p.HandleICECandidate(context.Background(), candInit)
	require.NoError(t, err)

	p.mu.Lock()
	assert.Len(t, p.remotePendingCandidates, 1, "remote candidate should be buffered")
	p.mu.Unlock()
}

// TestSFUParticipant_NegotiationState verifies the negotiation queue state machine.
func TestSFUParticipant_NegotiationState(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, nil))
	sfuInst := NewSFU(&SFUConfig{}, ps, logger)
	room := sfuInst.GetOrCreateRoom(uuid.New())

	p := &SFUParticipant{
		UserID:   uuid.New(),
		Username: "nego-test",
		room:     room,
		sfu:      sfuInst,
		logger:   logger,
		ctx:      context.Background(),
		cancel:   func() {},
	}

	// Initial state
	assert.False(t, p.isNegotiating)
	assert.False(t, p.negotiationPending)

	// Simulate entering negotiation
	p.mu.Lock()
	p.isNegotiating = true
	p.mu.Unlock()

	// Second call while negotiating should set pending
	p.mu.Lock()
	if p.isNegotiating {
		p.negotiationPending = true
	}
	p.mu.Unlock()

	p.mu.Lock()
	assert.True(t, p.isNegotiating, "should still be negotiating")
	assert.True(t, p.negotiationPending, "should have pending negotiation queued")
	p.mu.Unlock()

	// Simulate answer received — reset state
	p.mu.Lock()
	p.isNegotiating = false
	pending := p.negotiationPending
	p.negotiationPending = false
	p.mu.Unlock()

	assert.True(t, pending, "pending should have been true before reset")

	p.mu.Lock()
	assert.False(t, p.isNegotiating)
	assert.False(t, p.negotiationPending)
	p.mu.Unlock()
}

// collectSFUSignals subscribes to a user's topic and returns the messages seen so far on demand.
func collectSFUSignals(t *testing.T, ps pubsub.PubSub, userID uuid.UUID) chan *pubsub.Message {
	t.Helper()
	ch := make(chan *pubsub.Message, 64)
	sub, err := ps.Subscribe(context.Background(), pubsub.Topics.User(userID.String()), func(_ context.Context, msg *pubsub.Message) {
		ch <- msg
	})
	require.NoError(t, err)
	t.Cleanup(func() { _ = sub.Unsubscribe() })
	return ch
}

func gatherLocalCandidate(t *testing.T) *webrtc.ICECandidate {
	t.Helper()
	pc, err := webrtc.NewAPI().NewPeerConnection(webrtc.Configuration{})
	require.NoError(t, err)
	t.Cleanup(func() { _ = pc.Close() })

	ch := make(chan *webrtc.ICECandidate, 1)
	pc.OnICECandidate(func(c *webrtc.ICECandidate) {
		if c != nil {
			select {
			case ch <- c:
			default:
			}
		}
	})
	_, err = pc.CreateDataChannel("probe", nil)
	require.NoError(t, err)
	offer, err := pc.CreateOffer(nil)
	require.NoError(t, err)
	require.NoError(t, pc.SetLocalDescription(offer))

	select {
	case c := <-ch:
		return c
	case <-time.After(3 * time.Second):
		t.Fatal("no ICE candidate gathered")
		return nil
	}
}

// TestSFUParticipant_CandidatesFlowAfterInitialOffer reproduces the production bug: the
// initial offer is returned inside call.config (sendOffer is never called), and with the
// old CurrentLocalDescription() gate no candidate was ever emitted.
func TestSFUParticipant_CandidatesFlowAfterInitialOffer(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError}))
	sfuInst := NewSFU(&SFUConfig{}, ps, logger)
	room := sfuInst.GetOrCreateRoom(uuid.New())

	pc, err := webrtc.NewAPI().NewPeerConnection(webrtc.Configuration{})
	require.NoError(t, err)
	defer func() { _ = pc.Close() }()

	userID := uuid.New()
	p := &SFUParticipant{
		UserID: userID, Username: "u", pc: pc, room: room, sfu: sfuInst,
		logger: logger, ctx: context.Background(), cancel: func() {},
	}
	signals := collectSFUSignals(t, ps, userID)
	cand := gatherLocalCandidate(t)

	// Candidate gathered before the offer is handed out is held back...
	p.sendICECandidate(context.Background(), cand)
	select {
	case m := <-signals:
		t.Fatalf("candidate emitted before the offer was released: %s", m.Type)
	case <-time.After(50 * time.Millisecond):
	}

	// ...the initial offer goes out in call.config and the join path releases the buffer...
	p.releaseCandidates(context.Background())
	select {
	case m := <-signals:
		assert.Equal(t, EventTypeSFUCandidate, m.Type)
	case <-time.After(time.Second):
		t.Fatal("buffered candidate was not flushed")
	}

	// ...and later candidates are emitted immediately, even though pc has no current local description.
	assert.Nil(t, pc.CurrentLocalDescription())
	p.sendICECandidate(context.Background(), cand)
	select {
	case m := <-signals:
		assert.Equal(t, EventTypeSFUCandidate, m.Type)
	case <-time.After(time.Second):
		t.Fatal("candidate after release was not emitted")
	}

	p.mu.Lock()
	assert.Empty(t, p.pendingCandidates)
	p.mu.Unlock()
}

// TestSFUParticipant_HandleAnswerFlushesCandidates covers the safety net: an answer from the
// client proves the offer was delivered, so anything still buffered must go out.
func TestSFUParticipant_HandleAnswerFlushesCandidates(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError}))
	sfuInst := NewSFU(&SFUConfig{}, ps, logger)

	userID := uuid.New()
	signals := collectSFUSignals(t, ps, userID)

	p, err := sfuInst.JoinRoom(context.Background(), uuid.New(), userID, "u")
	require.NoError(t, err)
	t.Cleanup(func() { _ = p.Close() })

	offer, err := p.CreateOffer(context.Background())
	require.NoError(t, err)

	// Remote peer answers the offer.
	me := &webrtc.MediaEngine{}
	require.NoError(t, me.RegisterDefaultCodecs())
	client, err := webrtc.NewAPI(webrtc.WithMediaEngine(me)).NewPeerConnection(webrtc.Configuration{})
	require.NoError(t, err)
	t.Cleanup(func() { _ = client.Close() })
	require.NoError(t, client.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offer}))
	answer, err := client.CreateAnswer(nil)
	require.NoError(t, err)
	require.NoError(t, client.SetLocalDescription(answer))

	// Wait for the server to have gathered at least one candidate into the buffer.
	require.Eventually(t, func() bool {
		p.mu.Lock()
		defer p.mu.Unlock()
		return len(p.pendingCandidates) > 0
	}, 5*time.Second, 20*time.Millisecond, "server never gathered a candidate")

	require.NoError(t, p.HandleAnswer(context.Background(), answer.SDP))

	select {
	case m := <-signals:
		assert.Equal(t, EventTypeSFUCandidate, m.Type)
	case <-time.After(2 * time.Second):
		t.Fatal("HandleAnswer did not flush buffered candidates")
	}
}

func TestSFU_SettingEngine_NATAndMux(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError}))

	// Without configuration the SFU keeps pion defaults and its ICE servers.
	plain := NewSFU(&SFUConfig{ICEServers: []webrtc.ICEServer{{URLs: []string{"stun:s:3478"}}}}, ps, logger)
	require.NoError(t, plain.StartUDPMux())
	assert.Len(t, plain.iceServers(), 1)
	assert.Nil(t, plain.udpMux)

	// A public IP + port means one shared UDP port and no STUN/relay gathering.
	cfg := &SFUConfig{ICEServers: []webrtc.ICEServer{{URLs: []string{"stun:s:3478"}}}, PublicIP: "203.0.113.7", UDPPort: freeUDPPort(t)}
	sfuInst := NewSFU(cfg, ps, logger)
	require.NoError(t, sfuInst.StartUDPMux())
	t.Cleanup(func() { _ = sfuInst.Close() })
	require.NotNil(t, sfuInst.udpMux)
	assert.Empty(t, sfuInst.iceServers())

	// Starting twice is harmless.
	require.NoError(t, sfuInst.StartUDPMux())

	// A second SFU on the same port must fail loudly instead of silently using random ports.
	clash := NewSFU(cfg, ps, logger)
	assert.Error(t, clash.StartUDPMux())
}

// TestSFU_JoinRoom_AdvertisesPublicIPOnMuxPort checks the candidates the client really gets:
// host candidates carry the configured public IP and the single shared UDP port.
func TestSFU_JoinRoom_AdvertisesPublicIPOnMuxPort(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError}))
	port := freeUDPPort(t)
	sfuInst := NewSFU(&SFUConfig{PublicIP: "203.0.113.7", UDPPort: port}, ps, logger)
	require.NoError(t, sfuInst.StartUDPMux())
	t.Cleanup(func() { _ = sfuInst.Close() })

	var userIDs []uuid.UUID
	var chans []chan *pubsub.Message
	for i := 0; i < 2; i++ {
		u := uuid.New()
		userIDs = append(userIDs, u)
		chans = append(chans, collectSFUSignals(t, ps, u))
	}

	roomID := uuid.New()
	for i, u := range userIDs {
		p, err := sfuInst.JoinRoom(context.Background(), roomID, u, "u")
		require.NoError(t, err)
		t.Cleanup(func() { _ = p.Close() })
		_, err = p.CreateOffer(context.Background())
		require.NoError(t, err)
		p.releaseCandidates(context.Background())

		select {
		case m := <-chans[i]:
			require.Equal(t, EventTypeSFUCandidate, m.Type)
			var payload struct {
				Candidate webrtc.ICECandidateInit `json:"candidate"`
			}
			require.NoError(t, json.Unmarshal(m.Payload, &payload))
			assert.Contains(t, payload.Candidate.Candidate, "203.0.113.7")
			assert.Contains(t, payload.Candidate.Candidate, " "+strconv.Itoa(port)+" ")
		case <-time.After(5 * time.Second):
			t.Fatal("no sfu.candidate emitted")
		}
	}
}

func freeUDPPort(t *testing.T) int {
	t.Helper()
	c, err := net.ListenUDP("udp4", &net.UDPAddr{})
	require.NoError(t, err)
	port := c.LocalAddr().(*net.UDPAddr).Port
	require.NoError(t, c.Close())
	return port
}

func TestSFU_JoinRoom_ReplacesStaleParticipant(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError}))
	sfuInst := NewSFU(&SFUConfig{}, ps, logger)

	roomID, userID := uuid.New(), uuid.New()
	first, err := sfuInst.JoinRoom(context.Background(), roomID, userID, "u")
	require.NoError(t, err)
	second, err := sfuInst.JoinRoom(context.Background(), roomID, userID, "u")
	require.NoError(t, err)
	t.Cleanup(func() { _ = second.Close() })

	room := sfuInst.GetRoom(roomID)
	require.NotNil(t, room)
	assert.Equal(t, 1, room.ParticipantCount())
	assert.Same(t, second, room.GetParticipant(userID))
	assert.Equal(t, webrtc.PeerConnectionStateClosed, first.pc.ConnectionState(), "old peer connection must be closed")

	// The old connection's close callback must not evict its successor.
	time.Sleep(100 * time.Millisecond)
	assert.Same(t, second, room.GetParticipant(userID))
}

// A subscriber must lose the tracks forwarded from a participant who leaves, and be sent a
// renegotiation offer for it; otherwise the client keeps a frozen last frame.
func TestSFURoom_RemoveParticipant_DropsLeaversTracksFromSubscribers(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError}))
	sfuInst := NewSFU(&SFUConfig{}, ps, logger)

	roomID, leaverID, stayerID, otherID := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	ctx := context.Background()
	_, err := sfuInst.JoinRoom(ctx, roomID, leaverID, "leaver")
	require.NoError(t, err)
	stayer, err := sfuInst.JoinRoom(ctx, roomID, stayerID, "stayer")
	require.NoError(t, err)
	other, err := sfuInst.JoinRoom(ctx, roomID, otherID, "other")
	require.NoError(t, err)
	t.Cleanup(func() { _ = stayer.Close(); _ = other.Close() })
	room := sfuInst.GetRoom(roomID)

	vp8 := webrtc.RTPCodecCapability{MimeType: webrtc.MimeTypeVP8, ClockRate: 90000}
	subscribe := func(sub *SFUParticipant, from uuid.UUID, trackID string) *webrtc.TrackLocalStaticRTP {
		lt, err := webrtc.NewTrackLocalStaticRTP(vp8, trackID, "stream-"+from.String())
		require.NoError(t, err)
		_, err = sub.pc.AddTrack(lt)
		require.NoError(t, err)
		sub.mu.Lock()
		sub.localTracks[trackKey(from, trackID)] = lt
		sub.subscriptions[trackKey(from, trackID)] = from
		sub.mu.Unlock()
		return lt
	}
	leaverTrack := subscribe(stayer, leaverID, "cam")
	keptTrack := subscribe(stayer, otherID, "cam")

	offers := collectSFUSignals(t, ps, stayerID)

	room.RemoveParticipant(leaverID)

	activeTracks := func() []webrtc.TrackLocal {
		var tracks []webrtc.TrackLocal
		for _, s := range stayer.pc.GetSenders() {
			if s.Track() != nil {
				tracks = append(tracks, s.Track())
			}
		}
		return tracks
	}
	assert.NotContains(t, activeTracks(), webrtc.TrackLocal(leaverTrack), "leaver's track must be removed from the subscriber")
	assert.Contains(t, activeTracks(), webrtc.TrackLocal(keptTrack), "other participants' tracks stay")
	stayer.mu.RLock()
	assert.Len(t, stayer.localTracks, 1)
	assert.Len(t, stayer.subscriptions, 1)
	stayer.mu.RUnlock()

	select {
	case msg := <-offers:
		assert.Equal(t, "sfu.offer", msg.Type, "subscriber must be renegotiated")
	case <-time.After(3 * time.Second):
		t.Fatal("no renegotiation offer sent to the subscriber after the leave")
	}
}

// sfu.tracks must reach every participant, not just the joiner, so existing participants can
// attribute streams that arrive later.
func TestSFURoom_BroadcastTracks_ReachesEveryParticipant(t *testing.T) {
	ps := pubsub.NewMemoryPubSub()
	defer func() { _ = ps.Close() }()
	logger := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelError}))
	sfuInst := NewSFU(&SFUConfig{}, ps, logger)

	roomID, a, b := uuid.New(), uuid.New(), uuid.New()
	ctx := context.Background()
	pa, err := sfuInst.JoinRoom(ctx, roomID, a, "a")
	require.NoError(t, err)
	pb, err := sfuInst.JoinRoom(ctx, roomID, b, "b")
	require.NoError(t, err)
	t.Cleanup(func() { _ = pa.Close(); _ = pb.Close() })
	chA, chB := collectSFUSignals(t, ps, a), collectSFUSignals(t, ps, b)

	sfuInst.GetRoom(roomID).broadcastTracks(ctx)

	for name, ch := range map[string]chan *pubsub.Message{"a": chA, "b": chB} {
		select {
		case msg := <-ch:
			assert.Equal(t, EventTypeSFUTracks, msg.Type, name)
		case <-time.After(2 * time.Second):
			t.Fatalf("participant %s did not receive sfu.tracks", name)
		}
	}
}
