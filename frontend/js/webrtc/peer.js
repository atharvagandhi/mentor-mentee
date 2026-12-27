/**
 * @fileoverview RTCPeerConnection lifecycle and ICE candidate exchanges
 * @module peer
 */
import { STUN_SERVERS } from '/js/config.js?v=2';

let activeIceServers = STUN_SERVERS.iceServers;

export function setMeetingIceServers(iceServers) {
    if (Array.isArray(iceServers) && iceServers.some(server => server?.urls)) {
        activeIceServers = iceServers;
    }
}

export function createPeerConnection(signaling, localStream, remoteId) {
    const pc = new RTCPeerConnection({ ...STUN_SERVERS, iceServers: activeIceServers });
    const pendingCandidates = [];
    let onTrackCallback = null;
    let makingOffer = false;
    let ignoreOffer = false;
    let isSettingRemoteAnswerPending = false;
    let pendingRenegotiation = false;
    let lastOfferAt = 0;
    let rapidOfferCount = 0;
    let signalChain = Promise.resolve();
    let outgoingIceSignalChain = Promise.resolve();
    const processedDescriptions = new Set();
    const polite = String(signaling.selfId || '') > String(remoteId || '');

    if (localStream && localStream.getTracks) {
        localStream.getTracks().forEach(track => {
            try {
                pc.addTrack(track, localStream);
            } catch (e) {
                console.warn('[WebRTC] Add track warning:', e);
            }
        });
    }

    pc.onicecandidate = event => {
        // Firestore writes are independent requests and can be observed out of
        // order. Queue all candidates, then send end-of-candidates after the
        // final candidate so the receiver can close this ICE gathering round.
        const iceSignal = event.candidate
            ? { candidate: event.candidate.toJSON() }
            : { endOfCandidates: true };
        outgoingIceSignalChain = outgoingIceSignalChain
            .then(async () => {
                if (pc.connectionState === 'closed') return;
                const sent = await signaling.sendSignal(remoteId, iceSignal);
                if (!sent) {
                    console.error('[WebRTC] ICE update could not be sent to the peer. Check meeting signaling permissions and connectivity.');
                }
            })
            .catch(error => {
                console.error('[WebRTC] ICE update failed:', error?.message || error);
            });
    };

    pc.oniceconnectionstatechange = () => {
        console.info(`[WebRTC] ICE connection (${remoteId}): ${pc.iceConnectionState}`);
        if (pc.iceConnectionState === 'connected' || pc.iceConnectionState === 'completed') {
            logSelectedIceRoute();
        } else if (pc.iceConnectionState === 'failed') {
            logGatheredCandidateTypes();
        }
    };
    pc.onconnectionstatechange = () => {
        console.info(`[WebRTC] Peer connection (${remoteId}): ${pc.connectionState}`);
    };
    pc.onicegatheringstatechange = () => {
        console.info(`[WebRTC] ICE gathering (${remoteId}): ${pc.iceGatheringState}`);
    };

    async function logSelectedIceRoute() {
        try {
            const report = await pc.getStats();
            const values = [...report.values()];
            const transport = values.find(item => item.type === 'transport' && item.selectedCandidatePairId);
            const pair = (transport && report.get(transport.selectedCandidatePairId))
                || values.find(item => item.type === 'candidate-pair' && item.state === 'succeeded' && (item.selected || item.nominated));
            if (!pair) return;
            const local = report.get(pair.localCandidateId);
            const remote = report.get(pair.remoteCandidateId);
            console.info(`[WebRTC] Media route to ${remoteId}: ${local?.candidateType || 'unknown'} → ${remote?.candidateType || 'unknown'} (${local?.protocol || 'unknown'})`);
        } catch (error) {
            console.info(`[WebRTC] Could not inspect selected media route to ${remoteId}:`, error?.name || 'stats unavailable');
        }
    }

    async function logGatheredCandidateTypes() {
        try {
            const report = await pc.getStats();
            const values = [...report.values()];
            const types = values
                .filter(item => item.type === 'local-candidate')
                .map(item => `${item.candidateType || 'unknown'}/${item.protocol || 'unknown'}`);
            const remoteTypes = values
                .filter(item => item.type === 'remote-candidate')
                .map(item => `${item.candidateType || 'unknown'}/${item.protocol || 'unknown'}`);
            const pairs = values
                .filter(item => item.type === 'candidate-pair' && (item.nominated || item.state === 'failed' || item.state === 'succeeded'))
                .map(pair => {
                    const local = report.get(pair.localCandidateId);
                    const remote = report.get(pair.remoteCandidateId);
                    return `${pair.state || 'unknown'} ${local?.candidateType || '?'}→${remote?.candidateType || '?'} ${local?.protocol || '?'}`;
                });
            console.info(`[WebRTC] Local candidate types for ${remoteId}: ${[...new Set(types)].join(', ') || 'none'}`);
            console.info(`[WebRTC] Remote candidate types for ${remoteId}: ${[...new Set(remoteTypes)].join(', ') || 'none'}`);
            if (pairs.length) {
                console.info(`[WebRTC] Candidate pairs for ${remoteId}: ${[...new Set(pairs)].join('; ')}`);
            }
            if (!types.some(type => type.startsWith('relay/'))) {
                console.info(`[WebRTC] No TURN relay candidate gathered for ${remoteId}; direct ICE routes only.`);
            }
        } catch (error) {
            console.info(`[WebRTC] Could not inspect local candidates for ${remoteId}:`, error?.name || 'stats unavailable');
        }
    }

    pc.ontrack = event => {
        console.info(`[WebRTC] Received ${event.track.kind} track from peer ${remoteId}.`);
        const stream = (event.streams && event.streams[0]) ? event.streams[0] : new MediaStream([event.track]);
        if (onTrackCallback) onTrackCallback(stream);
    };

    function flushPendingRenegotiation() {
        if (!pendingRenegotiation) return;
        if (pc.signalingState !== 'stable' || makingOffer || pc.connectionState === 'closed') return;
        pendingRenegotiation = false;
        createOffer();
    }

    pc.onsignalingstatechange = () => {
        if (pc.signalingState === 'stable') {
            flushPendingRenegotiation();
        }
    };

    async function createOffer(options = undefined) {
        if (pc.connectionState === 'closed') return;
        if (pc.signalingState !== 'stable' || makingOffer) {
            if (!options?.iceRestart) pendingRenegotiation = true;
            return;
        }
        const now = Date.now();
        // Guard against accidental negotiation storms / Firestore POST floods.
        if (!options?.iceRestart && now - lastOfferAt < 1000) {
            rapidOfferCount += 1;
            if (rapidOfferCount >= 4) {
                console.warn(`[WebRTC] Throttled rapid renegotiation with peer ${remoteId}.`);
                return;
            }
            if (!pendingRenegotiation) {
                pendingRenegotiation = true;
                setTimeout(() => flushPendingRenegotiation(), 1000 - (now - lastOfferAt) + 50);
            }
            return;
        }
        rapidOfferCount = 0;
        lastOfferAt = now;
        try {
            makingOffer = true;
            const offer = await pc.createOffer(options);
            await pc.setLocalDescription(offer);
            console.info(`[WebRTC] Sending ${options?.iceRestart ? 'ICE-restart ' : ''}offer to peer ${remoteId}.`);
            const sent = await signaling.sendSignal(remoteId, { description: pc.localDescription.toJSON() });
            if (!sent) throw new Error('Offer could not be sent to the peer. Check meeting signaling permissions and connectivity.');
        } catch (e) {
            console.error('[WebRTC] Error creating offer:', e);
        } finally {
            makingOffer = false;
        }
    }

    // Do NOT trigger createOffer() automatically from pc.onnegotiationneeded.
    // On multi-peer/Firestore signaling, both sides firing negotiationneeded after
    // addTrack()/answer() causes an infinite offer/answer/ICE-gathering loop.
    // Offers are sent explicitly by:
    //   1. the newly joining peer (meeting-room.js createPeer with offer=true),
    //   2. addOrReplaceTrack() when a brand-new media track is added later,
    //   3. restartIce() on ICE failure/disconnect.

    async function addOrReplaceTrack(track, stream) {
        if (!track) return;
        const sender = pc.getSenders().find(item => item.track?.kind === track.kind);
        if (sender) {
            await sender.replaceTrack(track);
            return;
        }
        const trackStream = stream?.getTracks?.().includes(track) ? stream : new MediaStream([track]);
        pc.addTrack(track, trackStream);
        // Explicitly renegotiate once for this newly added track.
        if (pc.signalingState === 'stable' && !makingOffer) {
            await createOffer();
        } else {
            pendingRenegotiation = true;
        }
    }

    async function addCandidateSafely(candidateData) {
        if (candidateData === null) {
            if (pc.remoteDescription?.type) {
                await pc.addIceCandidate(null);
            } else {
                pendingCandidates.push(null);
            }
            return;
        }
        if (!candidateData) return;
        try {
            const candidate = new RTCIceCandidate(candidateData);
            if (pc.remoteDescription && pc.remoteDescription.type) {
                await pc.addIceCandidate(candidate);
            } else {
                pendingCandidates.push(candidate);
            }
        } catch (e) {
            console.warn('[WebRTC] ICE candidate add warning:', e);
        }
    }

    function handleSignal(signal) {
        const result = signalChain.then(() => processSignal(signal));
        signalChain = result.catch(error => {
            console.error('[WebRTC] Signal processing failed:', error?.message || error);
        });
        return result;
    }

    async function processSignal(signal) {
        try {
            if (signal.description) {
                const description = signal.description;
                const descriptionKey = `${description.type}:${description.sdp || ''}`;
                if (processedDescriptions.has(descriptionKey)) return;
                if (description.type === 'answer' && pc.signalingState !== 'have-local-offer') {
                    processedDescriptions.add(descriptionKey);
                    console.info(`[WebRTC] Ignored stale answer from peer ${remoteId}; no local offer is pending.`);
                    return;
                }

                const readyForOffer = !makingOffer && (
                    pc.signalingState === 'stable' || isSettingRemoteAnswerPending
                );
                const offerCollision = description.type === 'offer' && !readyForOffer;
                ignoreOffer = !polite && offerCollision;
                if (ignoreOffer) return;

                if (offerCollision && polite) {
                    await pc.setLocalDescription({ type: 'rollback' });
                }

                isSettingRemoteAnswerPending = description.type === 'answer';
                try {
                    try {
                        await pc.setRemoteDescription(new RTCSessionDescription(description));
                    } catch (error) {
                        if (description.type === 'answer'
                            && error?.name === 'InvalidAccessError'
                            && pc.signalingState === 'have-local-offer') {
                            await pc.setLocalDescription({ type: 'rollback' });
                            processedDescriptions.add(descriptionKey);
                            console.warn(`[WebRTC] Rolled back an incompatible answer from peer ${remoteId}; retrying negotiation.`);
                            setTimeout(() => createOffer(), 0);
                            return;
                        }
                        throw error;
                    }
                    processedDescriptions.add(descriptionKey);
                    if (processedDescriptions.size > 50) {
                        processedDescriptions.delete(processedDescriptions.values().next().value);
                    }
                } finally {
                    isSettingRemoteAnswerPending = false;
                }
                while (pendingCandidates.length) {
                    const cand = pendingCandidates.shift();
                    try {
                        await pc.addIceCandidate(cand);
                    } catch (e) {
                        console.warn('[WebRTC] Error flushing candidate:', e);
                    }
                }
                if (signal.description.type === 'offer') {
                    await pc.setLocalDescription(await pc.createAnswer());
                    console.info(`[WebRTC] Sending answer to peer ${remoteId}.`);
                    const sent = await signaling.sendSignal(remoteId, { description: pc.localDescription.toJSON() });
                    if (!sent) throw new Error('Answer could not be sent to the peer. Check meeting signaling permissions and connectivity.');
                }
            }
            if ((signal.candidate || signal.endOfCandidates) && !ignoreOffer) {
                await addCandidateSafely(signal.endOfCandidates ? null : signal.candidate);
            }
        } catch (e) {
            if (e?.name !== 'InvalidStateError') console.error('[WebRTC] Error handling signal:', e);
            else console.warn('[WebRTC] Ignored stale negotiation signal:', e.message);
        }
    }

    function replaceVideoTrack(track) {
        const sender = pc.getSenders().find(item => item.track?.kind === 'video');
        if (sender) return sender.replaceTrack(track || null);
        if (track) return addOrReplaceTrack(track, localStream);
        return Promise.resolve();
    }

    function restartIce() {
        // Keep one deterministic peer as the ICE restart initiator so crossed
        // restart offers cannot produce incompatible DTLS roles.
        if (polite || pc.signalingState !== 'stable' || pc.connectionState === 'closed' || makingOffer) {
            return false;
        }
        try {
            if (pc.restartIce) pc.restartIce();
        } catch (_) {}
        // Explicitly send an iceRestart offer because some mobile/WebKit engines
        // do not fire negotiationneeded promptly after pc.restartIce().
        createOffer({ iceRestart: true });
        return true;
    }

    return {
        pc,
        polite,
        createOffer,
        handleSignal,
        restartIce,
        logIceDiagnostics: logGatheredCandidateTypes,
        addOrReplaceTrack,
        replaceVideoTrack,
        onTrack(callback) { onTrackCallback = callback; },
        close() { pc.close(); }
    };
}
