const cameraState = document.getElementById("camera-state");
const gestureState = document.getElementById("gesture-state");
const warning = document.getElementById("warning");
const typedText = document.getElementById("typed-text");
const cameraEl = document.getElementById("camera");
const captureEl = document.getElementById("capture");
const overlay = document.getElementById("overlay");
const layerPanelEl = document.getElementById("layer-panel");
const crossPanelEl = document.getElementById("cross-panel");
const ctx = overlay.getContext("2d");

const layers = [
    {
        id: "vowel",
        name: "母音",
        note: "A/E/I/O/U",
        chars: { up: "A", right: "E", down: "I", left: "O", center: "U" }
    },
    {
        id: "c1",
        name: "子音1",
        note: "K/S/T/N/H",
        chars: { up: "K", right: "S", down: "T", left: "N", center: "H" }
    },
    {
        id: "c2",
        name: "子音2",
        note: "M/Y/R/W/G",
        chars: { up: "M", right: "Y", down: "R", left: "W", center: "G" }
    },
    {
        id: "ops",
        name: "操作",
        note: "句読点/削除",
        chars: { up: ".", right: "?", down: "!", left: " ", center: "⌫" }
    }
];

let input = "";
let selectedLayerId = layers[0].id;
let hoveredLayerId = null;
let activeDirection = "center";
let lastLayerPinchAt = 0;
let lastTypePinchAt = 0;
let rightPinchPrev = false;
let leftLayerCandidateId = null;
let leftLayerCandidateStartedAt = 0;
let rightTrail = [];
let lastRightGestureAt = 0;
let rightBaseZ = null;

const pinchThreshold = 0.055;
const layerCommitCooldownMs = 380;
const typeCommitCooldownMs = 220;
const layerGestureLockMs = 140;
const rightTrailWindowMs = 320;
const rightGestureCooldownMs = 90;
const swipeDistanceThresholdPx = 22;
const axisDominanceRatio = 1.2;
const pushDistanceThreshold = 0.024;
const pushMaxPlanarMovementPx = 28;
const rightBaseZAlpha = 0.08;
const horizontalSwipeInvert = true;
const centerLargeSwipeThresholdPx = 78;

function getLayerById(id) {
    return layers.find((layer) => layer.id === id) || layers[0];
}

function buildLayerPanel() {
    layerPanelEl.innerHTML = "";
    layers.forEach((layer) => {
        const btn = document.createElement("div");
        btn.className = "layer-btn";
        btn.dataset.layerId = layer.id;
        btn.innerHTML = `${layer.name}<br /><span class="small">${layer.note}</span>`;
        layerPanelEl.appendChild(btn);
    });
}

function refreshLayerPanel() {
    const items = layerPanelEl.querySelectorAll(".layer-btn");
    items.forEach((item) => {
        const id = item.dataset.layerId;
        item.classList.toggle("active", id === selectedLayerId);
        item.classList.toggle("hover", id === hoveredLayerId);
    });
}

function refreshCrossChars() {
    const layer = getLayerById(selectedLayerId);
    const slots = crossPanelEl.querySelectorAll(".cross-slot");
    slots.forEach((slot) => {
        const dir = slot.dataset.dir;
        slot.textContent = layer.chars[dir];
        slot.classList.toggle("active", dir === activeDirection);
    });
}

function setTypedText() {
    typedText.textContent = input.length > 0 ? input : "ここに入力されます";
}

function resizeOverlay() {
    const rect = cameraEl.getBoundingClientRect();
    overlay.width = rect.width;
    overlay.height = rect.height;
}

function toScreenPoint(lm, targetRect, mirrorX = true) {
    const normalizedX = mirrorX ? 1 - lm.x : lm.x;
    return {
        x: targetRect.left + normalizedX * targetRect.width,
        y: targetRect.top + lm.y * targetRect.height
    };
}

function isPinching(landmarks) {
    const thumb = landmarks[4];
    const index = landmarks[8];
    const distance = Math.hypot(thumb.x - index.x, thumb.y - index.y, thumb.z - index.z);
    return distance < pinchThreshold;
}

function drawResults(landmarks, color) {
    drawConnectors(ctx, landmarks, HAND_CONNECTIONS, { color, lineWidth: 3 });
    drawLandmarks(ctx, landmarks, { color, lineWidth: 1, radius: 4 });
}

function fingerDistance(landmarks, a, b) {
    return Math.hypot(
        landmarks[a].x - landmarks[b].x,
        landmarks[a].y - landmarks[b].y,
        landmarks[a].z - landmarks[b].z
    );
}

function isFingerPairPinch(landmarks, a, b, threshold = pinchThreshold) {
    return fingerDistance(landmarks, a, b) < threshold;
}

function getPalmScale(landmarks) {
    const wristToIndexMcp = fingerDistance(landmarks, 0, 5);
    const wristToPinkyMcp = fingerDistance(landmarks, 0, 17);
    return Math.max((wristToIndexMcp + wristToPinkyMcp) / 2, 0.06);
}

function isFist(landmarks) {
    const palmScale = getPalmScale(landmarks);
    const fistDistance = palmScale * 0.78;
    const fingers = [
        { tip: 8, mcp: 5 },
        { tip: 12, mcp: 9 },
        { tip: 16, mcp: 13 },
        { tip: 20, mcp: 17 }
    ];
    const curledCount = fingers.filter((finger) => fingerDistance(landmarks, finger.tip, 0) < fistDistance).length;
    const thumbNearPalm = fingerDistance(landmarks, 4, 0) < palmScale * 0.95;
    return curledCount >= 3 && thumbNearPalm;
}

function detectLeftLayerGesture(landmarks) {
    if (isFist(landmarks)) {
        return "ops";
    }
    if (isFingerPairPinch(landmarks, 4, 8)) {
        return "vowel";
    }
    if (isFingerPairPinch(landmarks, 4, 12)) {
        return "c1";
    }
    if (isFingerPairPinch(landmarks, 4, 16)) {
        return "c2";
    }
    return null;
}

function resetLayerGestureState() {
    leftLayerCandidateId = null;
    leftLayerCandidateStartedAt = 0;
    hoveredLayerId = null;
}

function updateRightTrail(point, now) {
    rightTrail.push({ ...point, t: now });
    const keepFrom = now - rightTrailWindowMs;
    rightTrail = rightTrail.filter((entry) => entry.t >= keepFrom);
}

function resetRightTrail() {
    rightTrail = [];
}

function updateRightBaseZ(z) {
    if (rightBaseZ === null) {
        rightBaseZ = z;
        return;
    }
    rightBaseZ = rightBaseZ * (1 - rightBaseZAlpha) + z * rightBaseZAlpha;
}

function resetRightGestureState() {
    resetRightTrail();
    rightBaseZ = null;
    lastRightGestureAt = 0;
}

function detectRightDirectionGesture() {
    if (rightTrail.length < 2 || rightBaseZ === null) {
        return null;
    }

    const oldest = rightTrail[0];
    const latest = rightTrail[rightTrail.length - 1];
    const dxRaw = latest.x - oldest.x;
    const dx = horizontalSwipeInvert ? -dxRaw : dxRaw;
    const dy = latest.y - oldest.y;
    const dz = rightBaseZ - latest.z;
    let maxPlanarDistance = 0;
    for (const point of rightTrail) {
        const planar = Math.hypot(point.x - oldest.x, point.y - oldest.y);
        if (planar > maxPlanarDistance) {
            maxPlanarDistance = planar;
        }
    }

    if (dz > pushDistanceThreshold && maxPlanarDistance < pushMaxPlanarMovementPx) {
        return "center";
    }
    if (maxPlanarDistance >= centerLargeSwipeThresholdPx) {
        return "center";
    }
    const absDx = Math.abs(dx);
    const absDy = Math.abs(dy);
    if (absDx >= swipeDistanceThresholdPx || absDy >= swipeDistanceThresholdPx) {
        if (absDx > absDy * axisDominanceRatio) {
            return dx > 0 ? "right" : "left";
        }
        if (absDy > absDx * axisDominanceRatio) {
            return dy > 0 ? "down" : "up";
        }
        if (absDx >= absDy) {
            return dx > 0 ? "right" : "left";
        }
        return dy > 0 ? "down" : "up";
    }
    return null;
}

function commitChar(layerId, direction) {
    const layer = getLayerById(layerId);
    const value = layer.chars[direction];

    if (value === "⌫") {
        input = input.slice(0, -1);
    } else {
        input += value;
    }
    setTypedText();
}

function parseHands(results, captureRect) {
    let leftHand = null;
    let rightHand = null;

    const list = (results.multiHandLandmarks || []).map((landmarks, index) => {
        const handedness = results.multiHandedness && results.multiHandedness[index] ? results.multiHandedness[index].label : "";
        const wrist = toScreenPoint(landmarks[0], captureRect, true);
        return { landmarks, handedness, wristX: wrist.x };
    });

    list.forEach((hand) => {
        // MediaPipeのhandednessはカメラ系の都合で体感左右と逆になることがあるため、
        // このUIでは左右を反転して割り当てる。
        if (hand.handedness === "Left") {
            rightHand = hand;
        } else if (hand.handedness === "Right") {
            leftHand = hand;
        }
    });

    if (!leftHand || !rightHand) {
        const sorted = [...list].sort((a, b) => a.wristX - b.wristX);
        if (!leftHand && sorted[0]) {
            leftHand = sorted[0];
        }
        if (!rightHand && sorted[1]) {
            rightHand = sorted[1];
        }
    }

    return { leftHand, rightHand };
}

async function init() {
    buildLayerPanel();
    refreshLayerPanel();
    refreshCrossChars();
    setTypedText();
    resizeOverlay();
    window.addEventListener("resize", resizeOverlay);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        warning.textContent = "このブラウザはカメラAPIに対応していません。";
        cameraState.textContent = "カメラ未対応";
        return;
    }

    const hands = new Hands({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`
    });
    hands.setOptions({
        maxNumHands: 2,
        modelComplexity: 1,
        minDetectionConfidence: 0.7,
        minTrackingConfidence: 0.6
    });

    hands.onResults((results) => {
        ctx.clearRect(0, 0, overlay.width, overlay.height);

        const captureRect = captureEl.getBoundingClientRect();
        const handCount = results.multiHandLandmarks ? results.multiHandLandmarks.length : 0;
        if (handCount === 0) {
            resetLayerGestureState();
            activeDirection = "center";
            resetRightGestureState();
            refreshLayerPanel();
            refreshCrossChars();
            gestureState.textContent = "左右の手をカメラに映してください";
            return;
        }

        const { leftHand, rightHand } = parseHands(results, captureRect);

        if (leftHand) {
            drawResults(leftHand.landmarks, "#2dd4bf");
            const now = Date.now();
            const nextCandidateId = detectLeftLayerGesture(leftHand.landmarks);
            hoveredLayerId = nextCandidateId;

            if (nextCandidateId !== leftLayerCandidateId) {
                leftLayerCandidateId = nextCandidateId;
                leftLayerCandidateStartedAt = now;
            }

            const isLockElapsed = nextCandidateId && now - leftLayerCandidateStartedAt >= layerGestureLockMs;
            if (isLockElapsed && now - lastLayerPinchAt > layerCommitCooldownMs && selectedLayerId !== nextCandidateId) {
                selectedLayerId = nextCandidateId;
                lastLayerPinchAt = now;
            }
        } else {
            resetLayerGestureState();
        }

        if (rightHand) {
            drawResults(rightHand.landmarks, "#60a5fa");
            const rightIndex = rightHand.landmarks[8];
            const rightPointer = toScreenPoint(rightIndex, captureRect, true);
            const now = Date.now();
            updateRightBaseZ(rightIndex.z);
            updateRightTrail({ x: rightPointer.x, y: rightPointer.y, z: rightIndex.z }, now);

            if (now - lastRightGestureAt >= rightGestureCooldownMs) {
                const nextDirection = detectRightDirectionGesture();
                if (nextDirection) {
                    activeDirection = nextDirection;
                    lastRightGestureAt = now;
                    resetRightTrail();
                }
            }

            const rightPinchNow = isPinching(rightHand.landmarks);
            if (rightPinchNow && !rightPinchPrev && now - lastTypePinchAt > typeCommitCooldownMs) {
                commitChar(selectedLayerId, activeDirection);
                lastTypePinchAt = now;
                const layer = getLayerById(selectedLayerId);
                gestureState.textContent = `入力: ${layer.name} / ${layer.chars[activeDirection]}`;
            } else {
                const layer = getLayerById(selectedLayerId);
                gestureState.textContent = `レイヤー: ${layer.name} / 方向: ${activeDirection}`;
            }
            rightPinchPrev = rightPinchNow;
        } else {
            activeDirection = "center";
            rightPinchPrev = false;
            resetRightGestureState();
            if (leftHand) {
                gestureState.textContent = "右手で十字方向を選んでピンチしてください";
            }
        }

        refreshLayerPanel();
        refreshCrossChars();
    });

    try {
        const cam = new Camera(cameraEl, {
            onFrame: async () => {
                await hands.send({ image: cameraEl });
            },
            width: 960,
            height: 540
        });
        await cam.start();
        cameraState.textContent = "カメラ起動成功";
        warning.textContent = "";
    } catch (error) {
        cameraState.textContent = "カメラ起動失敗";
        warning.textContent = "カメラ権限を許可して再読み込みしてください。";
        console.error(error);
    }
}

init();
