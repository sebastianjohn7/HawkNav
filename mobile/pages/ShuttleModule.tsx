import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { GlassView } from "expo-glass-effect";
import { useAuth } from "../lib/auth";
import { apiUrl, DEFAULT_SHUTTLE_ID, supabase } from "../lib/config";
import { canUseLiquidGlass, GLASS_WHITE_TINT } from "../lib/glass";
import { ACCESS } from "../lib/roles";
import { DriverScreen } from "../screens/DriverScreen";
import { RiderScreen } from "../screens/RiderScreen";
import { ShuttleMapView, type MapStop } from "../widgets/ShuttleMapView";

type ShuttleMode = "rider" | "driver";

type Position = {
  lat: number;
  lng: number;
  heading: number | null;
  updated_at?: string;
};

type PositionRow = Position & { shuttle_id: string };

/** Among checked-in buses, prefer the freshest GPS plot. */
function newestCheckedIn(
  pollingIds: string[],
  byId: Record<string, Position>,
): Position | null {
  let best: Position | null = null;
  let bestAt = -1;
  for (const id of pollingIds) {
    const row = byId[id];
    if (!row || typeof row.lat !== "number" || typeof row.lng !== "number") {
      continue;
    }
    const at = row.updated_at ? Date.parse(row.updated_at) : 0;
    if (!Number.isFinite(at) || at < bestAt) continue;
    best = row;
    bestAt = at;
  }
  return best;
}

type Props = {
  /** Distance from the screen bottom to the sheet, so it clears the tab bar. */
  sheetBottom: number;
};

/** Campus map full screen; rider and driver content sit over it. */
export function ShuttleModule({ sheetBottom }: Props) {
  const { role: userRole } = useAuth();
  const canDrive = userRole ? ACCESS[userRole].canDrive : false;
  const [pickedMode, setMode] = useState<ShuttleMode>("rider");
  // Students and faculty stay on the rider sheet.
  const mode: ShuttleMode = canDrive ? pickedMode : "rider";
  const [positionsById, setPositionsById] = useState<Record<string, Position>>(
    {},
  );
  const [pollingIds, setPollingIds] = useState<string[]>([]);
  const [stops, setStops] = useState<MapStop[]>([]);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [stopFocus, setStopFocus] = useState<{ id: string; n: number } | null>(
    null,
  );
  const [mapPick, setMapPick] = useState<{ id: string; n: number } | null>(null);
  const [coverFraction, setCoverFraction] = useState(0);
  const [driverShuttleId, setDriverShuttleId] = useState(DEFAULT_SHUTTLE_ID);

  const position = useMemo(() => {
    if (mode === "driver") {
      return positionsById[driverShuttleId] ?? null;
    }
    // Rider: only checked-in buses; if several, newest GPS.
    return newestCheckedIn(pollingIds, positionsById);
  }, [mode, driverShuttleId, pollingIds, positionsById]);

  useEffect(() => {
    let cancelled = false;
    fetch(`${apiUrl}/stops`)
      .then((res) => res.json())
      .then(
        (body: {
          stops?: Array<
            MapStop & { lat?: number; lng?: number; runs_today?: boolean }
          >;
        }) => {
          if (cancelled) return;
          // All geocoded stops get pins; sidebar green dots mark runs_today.
          const pins = (body.stops ?? []).flatMap((stop) => {
            if (!Number.isFinite(stop.lat) || !Number.isFinite(stop.lng)) {
              return [];
            }
            return [
              {
                stop_id: stop.stop_id,
                name: stop.name,
                lat: stop.lat as number,
                lng: stop.lng as number,
              },
            ];
          });
          setStops(pins);
        },
      )
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Who is checked in (API in-memory polls) — riders only follow these.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      fetch(`${apiUrl}/shuttles`)
        .then((res) => res.json())
        .then((body: { shuttles?: Array<{ id: string; polling: boolean }> }) => {
          if (cancelled) return;
          setPollingIds(
            (body.shuttles ?? [])
              .filter((shuttle) => shuttle.polling)
              .map((shuttle) => shuttle.id),
          );
        })
        .catch(() => {});
    };
    load();
    const id = setInterval(load, 2000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);

  // All shuttle GPS rows — rider picks among checked-in; driver uses their bus.
  useEffect(() => {
    if (!supabase) return;
    const client = supabase;

    client
      .from("shuttle_positions")
      .select("shuttle_id,lat,lng,heading,updated_at")
      .then(({ data }) => {
        if (!data) return;
        const next: Record<string, Position> = {};
        for (const row of data as PositionRow[]) {
          if (!row.shuttle_id || typeof row.lat !== "number") continue;
          next[row.shuttle_id] = {
            lat: row.lat,
            lng: row.lng,
            heading: row.heading ?? null,
            updated_at: row.updated_at,
          };
        }
        setPositionsById(next);
      });

    const channel = client
      .channel("shuttle_positions_map_all")
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "shuttle_positions",
        },
        (payload) => {
          const row = payload.new as PositionRow | undefined;
          if (!row?.shuttle_id || typeof row.lat !== "number") return;
          setPositionsById((prev) => ({
            ...prev,
            [row.shuttle_id]: {
              lat: row.lat,
              lng: row.lng,
              heading: row.heading ?? null,
              updated_at: row.updated_at,
            },
          }));
        },
      )
      .subscribe();

    return () => {
      void client.removeChannel(channel);
    };
  }, []);

  return (
    <View style={styles.root}>
      <View style={StyleSheet.absoluteFill}>
        <ShuttleMapView
          shuttleLat={position?.lat}
          shuttleLng={position?.lng}
          stops={stops}
          selectedStopId={selectedStopId}
          focusStopId={stopFocus?.id}
          focusNonce={stopFocus?.n ?? 0}
          obscuredFraction={coverFraction}
          onSelectStop={
            mode === "rider"
              ? (stopId) => {
                  setSelectedStopId(stopId);
                  setMapPick((current) => ({
                    id: stopId,
                    n: (current?.n ?? 0) + 1,
                  }));
                  setStopFocus((current) => ({
                    id: stopId,
                    n: (current?.n ?? 0) + 1,
                  }));
                }
              : undefined
          }
        />
      </View>

      {canDrive && (
        <View style={styles.toggleWrap} pointerEvents="box-none">
          {canUseLiquidGlass() ? (
            <GlassView
              style={styles.toggleGlass}
              glassEffectStyle="regular"
              isInteractive
              tintColor={GLASS_WHITE_TINT}
            >
              <Pressable
                style={[styles.toggleSide, mode === "rider" && styles.toggleOnGlass]}
                onPress={() => setMode("rider")}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === "rider" }}
                accessibilityLabel="Rider"
              >
                <Ionicons
                  name="walk"
                  size={18}
                  color={mode === "rider" ? "#0B6E4F" : "#666"}
                />
              </Pressable>
              <Pressable
                style={[
                  styles.toggleSide,
                  mode === "driver" && styles.toggleOnGlass,
                ]}
                onPress={() => setMode("driver")}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === "driver" }}
                accessibilityLabel="Driver"
              >
                <Ionicons
                  name="bus"
                  size={18}
                  color={mode === "driver" ? "#0B6E4F" : "#666"}
                />
              </Pressable>
            </GlassView>
          ) : (
            <View style={styles.toggle}>
              <Pressable
                style={[styles.toggleSide, mode === "rider" && styles.toggleOn]}
                onPress={() => setMode("rider")}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === "rider" }}
                accessibilityLabel="Rider"
              >
                <Ionicons
                  name="walk"
                  size={18}
                  color={mode === "rider" ? "#0B6E4F" : "#666"}
                />
              </Pressable>
              <Pressable
                style={[styles.toggleSide, mode === "driver" && styles.toggleOn]}
                onPress={() => setMode("driver")}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === "driver" }}
                accessibilityLabel="Driver"
              >
                <Ionicons
                  name="bus"
                  size={18}
                  color={mode === "driver" ? "#0B6E4F" : "#666"}
                />
              </Pressable>
            </View>
          )}
        </View>
      )}

      {mode === "rider" ? (
        <RiderScreen
          sheetBottom={sheetBottom}
          shuttleLat={position?.lat}
          shuttleLng={position?.lng}
          onSelectedStop={setSelectedStopId}
          mapPickStopId={mapPick?.id}
          mapPickNonce={mapPick?.n ?? 0}
          onFocusStop={(stopId) =>
            setStopFocus((current) => ({ id: stopId, n: (current?.n ?? 0) + 1 }))
          }
          onCoverFraction={setCoverFraction}
        />
      ) : (
        <DriverScreen
          sheetBottom={sheetBottom}
          onShuttleId={setDriverShuttleId}
          onLocalPosition={(p) =>
            setPositionsById((prev) => ({
              ...prev,
              [driverShuttleId]: {
                lat: p.lat,
                lng: p.lng,
                heading: p.heading,
                updated_at: new Date().toISOString(),
              },
            }))
          }
          onCoverFraction={setCoverFraction}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#fff" },
  toggleWrap: {
    position: "absolute",
    top: 10,
    left: 0,
    right: 0,
    alignItems: "center",
    zIndex: 2,
  },
  toggle: {
    flexDirection: "row",
    backgroundColor: "#fff",
    borderRadius: 999,
    padding: 3,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: "#ddd",
    shadowColor: "#000",
    shadowOpacity: 0.1,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 1 },
    elevation: 3,
  },
  // No border / solid fill — those blank out Liquid Glass.
  toggleGlass: {
    flexDirection: "row",
    borderRadius: 999,
    padding: 3,
  },
  toggleSide: {
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 999,
  },
  toggleOn: { backgroundColor: "#cfe8dc" },
  toggleOnGlass: { backgroundColor: "rgba(11, 110, 79, 0.22)" },
});
