"use client";

import { useEffect, useState } from "react";

// Se actualiza solo el texto del contador. El vencimiento real se valida en la base.
export function MatchCountdown({ deadline, offset }: { deadline: string; offset: number }) {
  const [now, setNow] = useState(() => Date.now());
  const end = Date.parse(deadline) - offset;
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= end) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [end]);
  const left = Math.min(300, Math.ceil((end - now) / 1000));
  if (!(left > 0)) return <span>Plazo finalizado</span>;
  return (
    <span className="tabular-nums" role="timer">
      {String(Math.floor(left / 60)).padStart(2, "0")}:{String(left % 60).padStart(2, "0")}
    </span>
  );
}
