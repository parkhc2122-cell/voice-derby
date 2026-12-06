"use strict";

const DERBY_SKINS = Object.freeze({
  classic: { name: "번개", label: "갈색 코트와 라임색 안장", coat: "#c77d47", shade: "#8b4d38", mane: "#392341", silk: "#d5f87a" },
  mint: { name: "민트", label: "흰색 코트와 민트색 안장", coat: "#ede2d9", shade: "#a395a4", mane: "#43556c", silk: "#8feae1" },
  berry: { name: "베리", label: "회보라색 코트와 베리색 안장", coat: "#a487c5", shade: "#695280", mane: "#422659", silk: "#eea4f6" },
  gold: { name: "골드", label: "황금색 코트와 주황색 안장", coat: "#df9e57", shade: "#a76239", mane: "#593a33", silk: "#ffbd70" },
  sky: { name: "하늘", label: "하늘색 코트와 파란색 안장", coat: "#85bce5", shade: "#4977a3", mane: "#29477d", silk: "#79aaff" },
  cherry: { name: "체리", label: "붉은 갈색 코트와 체리색 안장", coat: "#b75c61", shade: "#7e3b49", mane: "#4c2339", silk: "#ff8293" },
  peach: { name: "복숭아", label: "복숭아색 코트와 분홍 안장", coat: "#ffc0a1", shade: "#b97864", mane: "#7f4654", silk: "#ff9bbd" },
  night: { name: "밤하늘", label: "먹색 코트와 보라색 안장", coat: "#5d6283", shade: "#454463", mane: "#27243f", silk: "#c3a1ff" },
  snow: { name: "설원", label: "눈빛 코트와 은색 안장", coat: "#f5f4fb", shade: "#b9c4d5", mane: "#6e7c9d", silk: "#e7ebff" },
  forest: { name: "숲", label: "풀빛 코트와 초록색 안장", coat: "#a3bb89", shade: "#65865b", mane: "#365641", silk: "#94df8b" },
  cocoa: { name: "코코아", label: "진갈색 코트와 크림색 안장", coat: "#93684e", shade: "#644437", mane: "#392c39", silk: "#efd1a4" },
  lemon: { name: "레몬", label: "연노랑 코트와 노란색 안장", coat: "#f8d98d", shade: "#c79854", mane: "#8b613a", silk: "#ffed7a" },
});

function drawDerbyHorse(ctx, silk, phase = 0, moving = false, skin = null) {
  if (!ctx) return;
  const appearance = Object.hasOwn(DERBY_SKINS, skin) ? DERBY_SKINS[skin] : null;
  const step = moving ? phase : 0;
  const bob = moving ? -Math.abs(Math.sin(step)) * 3 : 0;
  const outline = "#21172b";
  const { coat, shade, mane } = appearance ?? DERBY_SKINS.classic;
  ctx.clearRect(0, 0, 200, 116);
  ctx.save();
  ctx.scale(1.35, 1.25);
  ctx.beginPath();
  ctx.ellipse(78, 84, 46, 4.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = "#08081568";
  ctx.fill();
  ctx.translate(0, bob);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";

  function shape(fill, draw) {
    ctx.beginPath();
    draw(ctx);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = outline;
    ctx.lineWidth = 2.8;
    ctx.stroke();
  }

  function limb(x, y, offset, rear, color) {
    const cycle = step + offset;
    const swing = moving ? Math.sin(cycle) : 0;
    const lift = moving ? Math.max(0, Math.cos(cycle)) * 14 : 0;
    const kneeX = x + (rear ? -7 : 3) + swing * 9;
    const kneeY = y + 16 - lift * .35;
    const hoofX = x + (rear ? -10 : 4) + swing * 25;
    const hoofY = 81 - lift;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(kneeX, kneeY);
    ctx.lineTo(hoofX, hoofY);
    ctx.strokeStyle = outline;
    ctx.lineWidth = 10;
    ctx.stroke();
    ctx.strokeStyle = color;
    ctx.lineWidth = 6.5;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(hoofX - 3, hoofY);
    ctx.lineTo(hoofX + 4, hoofY);
    ctx.strokeStyle = "#302333";
    ctx.lineWidth = 7;
    ctx.stroke();
  }

  limb(45, 49, 1, true, shade);
  limb(92, 48, 3.7, false, shade);
  const flick = moving ? Math.sin(step - .4) * 4 : 0;
  shape(mane, p => {
    p.moveTo(39, 45);
    p.bezierCurveTo(20, 31, 15, 44, 5, 60 + flick);
    p.bezierCurveTo(24, 60 + flick, 23, 47 + flick, 41, 54);
  });
  shape(coat, p => {
    p.moveTo(37, 38);
    p.bezierCurveTo(52, 28, 72, 40, 86, 33);
    p.bezierCurveTo(94, 29, 96, 11, 107, 13);
    p.lineTo(107, 5);
    p.quadraticCurveTo(114, 5, 115, 17);
    p.lineTo(121, 18);
    p.quadraticCurveTo(131, 24, 137, 32);
    p.quadraticCurveTo(141, 42, 128, 44);
    p.lineTo(112, 36);
    p.bezierCurveTo(105, 51, 102, 60, 86, 62);
    p.bezierCurveTo(64, 66, 41, 64, 33, 55);
    p.quadraticCurveTo(27, 45, 37, 38);
  });
  shape(mane, p => {
    p.moveTo(109, 15);
    p.bezierCurveTo(99, 11, 94, 25, 86, 30);
    p.lineTo(81, 40);
    p.quadraticCurveTo(96, 43, 100, 31);
    p.quadraticCurveTo(109, 28, 109, 15);
  });
  shape("#f5c499", p => {
    p.moveTo(126, 28);
    p.quadraticCurveTo(135, 30, 138, 36);
    p.quadraticCurveTo(138, 44, 128, 42);
    p.lineTo(120, 38);
  });
  ctx.fillStyle = outline;
  ctx.beginPath();
  ctx.ellipse(119, 26, 2.6, 3.8, -.15, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.ellipse(133, 36, 1.3, 1.8, -.3, 0, Math.PI * 2);
  ctx.fill();
  shape(appearance?.silk ?? silk, p => {
    p.moveTo(52, 34); p.lineTo(82, 37); p.lineTo(78, 55); p.quadraticCurveTo(65, 59, 53, 53);
  });
  ctx.fillStyle = "#302333";
  ctx.fillRect(55, 42, 22, 3);
  limb(48, 53, 4.2, true, coat);
  limb(96, 51, .5, false, coat);
  ctx.restore();
}
