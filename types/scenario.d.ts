import microMap = require('./micromap');

/** Scenario times and durations are in milliseconds. */
declare function scenario(input?: scenario.Input, options?: { time?: number; speed?: number }): scenario.Player;
declare namespace scenario {
  const MAX_DURATION: 604800000;
  type Properties = Record<string, unknown>;
  type Timed = { time: number } | { t: number };
  type Located = { coordinates: microMap.LonLat } | { position: microMap.LonLat };
  type KeyframeInput = Timed & Located & { status?: string | null; properties?: Properties };
  type EntityInput = { id: string; type?: string; properties?: Properties }
    & ({ position: microMap.LonLat; status?: string | null } | { track: KeyframeInput[] });
  interface EventInput {
    id?: string;
    type?: string;
    title?: string;
    message?: string;
    coordinates?: microMap.LonLat | null;
    properties?: Properties;
  }
  interface Input {
    version?: 1;
    id?: string | null;
    title?: string;
    duration?: number;
    entities?: EntityInput[];
    events?: Array<EventInput & Timed>;
  }
  interface Keyframe { time: number; coordinates: microMap.LonLat; status: string | null; properties: Properties; }
  interface Entity { id: string; type: string; properties: Properties; track: Keyframe[]; }
  interface ScenarioEvent extends Required<Omit<EventInput, 'message'>> { time: number; }
  interface Scenario extends Required<Input> { entities: Entity[]; events: ScenarioEvent[]; }
  interface State extends Omit<Entity, 'track'>, Omit<Keyframe, 'time'> {}
  interface Snapshot { time: number; duration: number; entities: State[]; events: ScenarioEvent[]; }
  interface Events {
    event: { event: ScenarioEvent; injected?: true; snapshot: Snapshot };
    entitychange: { entity: State };
    scenariochange: { scenario: Scenario };
    tick: { snapshot: Snapshot };
    time: { previousTime: number; snapshot: Snapshot };
    speed: { speed: number };
    pause: { reason: string };
    play: {};
    destroy: {};
  }
  type Listener<T extends keyof Events> = (event: { target: Player; type: T; time: number; duration: number } & Events[T]) => void;
  interface Player {
    on<T extends keyof Events>(type: T, listener: Listener<T>): this;
    off<T extends keyof Events>(type: T, listener?: Listener<T>): this;
    load(input: Input): this;
    getScenario(): Scenario;
    toJSON(): Scenario;
    getTime(): number;
    getDuration(): number;
    getSpeed(): number;
    isPlaying(): boolean;
    getSnapshot(time?: number): Snapshot;
    seek(time: number, options?: { events?: boolean }): this;
    step(delta: number): this;
    play(): this;
    pause(reason?: string): this;
    setSpeed(speed: number): this;
    inject(event: EventInput & Partial<Timed>): ScenarioEvent | null;
    addEntity(entity: EntityInput): this;
    removeEntity(id: string): this;
    setEntityState(id: string, patch: Partial<Located> & { status?: string; properties?: Properties }): this;
    destroy(): void;
  }
  function normalize(input: Input): Scenario;
}
export = scenario;
