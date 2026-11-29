type Device = { id: string; name: string; online: boolean; seenAt: string };

function TopologyIcon({ kind }: { kind: "server" | "phone" | "computer" }) {
  return <span className="topology-icon" data-kind={kind} aria-hidden="true"><i /></span>;
}

export function DeviceTopology({ devices }: { devices: readonly Device[] }) {
  return <div className="device-topology" tabIndex={0} role="region" aria-label="设备连接图">
    <div className="topology-diagram">
      <div className="topology-node topology-server"><TopologyIcon kind="server" /><strong>服务器</strong></div>
      {devices.length > 0 && <ul className="topology-devices">
        {[...devices].reverse().map(device => {
          const kind = /^(android|ios|iphone|ipad)(\s|$)/i.test(device.name) ? "phone" : "computer";
          return <li key={device.id} className="topology-node topology-device" data-online={device.online}>
            <TopologyIcon kind={kind} />
            <strong>{device.name}</strong>
            <span className="topology-state">{device.online ? "在线" : "离线"}</span>
            <time dateTime={device.seenAt}>最近同步 {new Date(device.seenAt).toLocaleString()}</time>
          </li>;
        })}
      </ul>}
    </div>
  </div>;
}
