import * as THREE from "three";

export const DEFAULT_MAX_DRAG_DISTANCE_PX = 5;

export interface RaycastHit {
  meshName: string;
  point: [number, number, number];
  distance: number;
}

export interface RaycastPickerOptions {
  domElement: HTMLElement;
  camera: THREE.Camera;
  targets?: THREE.Object3D[];
  onHit?: (hit: RaycastHit | null) => void;
  recursive?: boolean;
  maxDragDistancePx?: number;
}

interface PointerDownState {
  x: number;
  y: number;
  pointerId: number | undefined;
}

function isEffectivelyVisible(object: THREE.Object3D): boolean {
  let current: THREE.Object3D | null = object;
  while (current) {
    if (!current.visible) {
      return false;
    }
    current = current.parent;
  }
  return true;
}

function isMeshObject(object: THREE.Object3D): object is THREE.Mesh {
  return (object as THREE.Mesh).isMesh === true;
}

/**
 * Pure Three.js raycast mesh picker with pre-allocated NDC Vector2 & Raycaster.
 */
export class RaycastPicker {
  readonly domElement: HTMLElement;

  private camera: THREE.Camera | null;
  private targets: THREE.Object3D[];
  private onHitCallback?: (hit: RaycastHit | null) => void;
  private readonly recursive: boolean;
  private readonly maxDragDistanceSq: number;

  // Pre-allocated math objects to avoid per-pick allocations
  private readonly pointerNdc = new THREE.Vector2();
  private readonly raycaster = new THREE.Raycaster();

  private pointerDownState: PointerDownState | null = null;
  private disposed = false;

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed) {
      return;
    }
    if (typeof event.button === "number" && event.button !== 0) {
      return;
    }
    this.pointerDownState = {
      x: event.clientX,
      y: event.clientY,
      pointerId: event.pointerId,
    };
  };

  private readonly handlePointerUp = (event: PointerEvent): void => {
    if (this.disposed) {
      return;
    }
    const downState = this.pointerDownState;
    this.pointerDownState = null;

    if (!downState) {
      return;
    }
    if (
      downState.pointerId !== undefined &&
      event.pointerId !== undefined &&
      downState.pointerId !== event.pointerId
    ) {
      return;
    }

    const dx = event.clientX - downState.x;
    const dy = event.clientY - downState.y;
    if (dx * dx + dy * dy > this.maxDragDistanceSq) {
      return;
    }

    this.pick(event.clientX, event.clientY);
  };

  private readonly handlePointerCancel = (): void => {
    this.pointerDownState = null;
  };

  constructor(options: RaycastPickerOptions) {
    if (!options?.domElement) {
      throw new Error("RaycastPicker requires a domElement");
    }
    if (!options?.camera) {
      throw new Error("RaycastPicker requires a THREE.Camera");
    }

    this.domElement = options.domElement;
    this.camera = options.camera;
    this.targets = options.targets ? [...options.targets] : [];
    this.onHitCallback = options.onHit;
    this.recursive = options.recursive ?? true;

    const maxDrag =
      options.maxDragDistancePx !== undefined &&
      Number.isFinite(options.maxDragDistancePx) &&
      options.maxDragDistancePx >= 0
        ? options.maxDragDistancePx
        : DEFAULT_MAX_DRAG_DISTANCE_PX;
    this.maxDragDistanceSq = maxDrag * maxDrag;

    this.domElement.addEventListener("pointerdown", this.handlePointerDown);
    this.domElement.addEventListener("pointerup", this.handlePointerUp);
    this.domElement.addEventListener("pointercancel", this.handlePointerCancel);
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  setCamera(camera: THREE.Camera): void {
    if (this.disposed) {
      return;
    }
    this.camera = camera;
  }

  setTargets(targets: THREE.Object3D[] | THREE.Object3D | null): void {
    if (this.disposed) {
      return;
    }
    if (!targets) {
      this.targets = [];
      return;
    }
    this.targets = Array.isArray(targets) ? [...targets] : [targets];
  }

  clearTargets(): void {
    this.targets = [];
  }

  setOnHit(callback: ((hit: RaycastHit | null) => void) | undefined): void {
    if (this.disposed) {
      return;
    }
    this.onHitCallback = callback;
  }

  clientToNdc(
    clientX: number,
    clientY: number,
    out: THREE.Vector2 = this.pointerNdc,
  ): THREE.Vector2 | null {
    if (this.disposed || !Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      return null;
    }
    const rect = this.domElement.getBoundingClientRect();
    if (!Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) {
      return null;
    }

    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    out.set(ndcX, ndcY);
    return out;
  }

  pick(clientX: number, clientY: number): RaycastHit | null {
    if (this.disposed || !this.camera) {
      return null;
    }
    const ndc = this.clientToNdc(clientX, clientY, this.pointerNdc);
    if (!ndc) {
      return null;
    }

    if (this.targets.length === 0) {
      this.onHitCallback?.(null);
      return null;
    }

    this.camera.updateMatrixWorld();
    this.raycaster.setFromCamera(ndc, this.camera);

    const intersections = this.raycaster.intersectObjects(this.targets, this.recursive);
    for (const hit of intersections) {
      if (!isMeshObject(hit.object) || !isEffectivelyVisible(hit.object)) {
        continue;
      }
      const meshName = hit.object.name.trim().length > 0 ? hit.object.name : hit.object.uuid;
      const payload: RaycastHit = {
        meshName,
        point: [hit.point.x, hit.point.y, hit.point.z],
        distance: hit.distance,
      };
      this.onHitCallback?.(payload);
      return payload;
    }

    this.onHitCallback?.(null);
    return null;
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;

    this.domElement.removeEventListener("pointerdown", this.handlePointerDown);
    this.domElement.removeEventListener("pointerup", this.handlePointerUp);
    this.domElement.removeEventListener("pointercancel", this.handlePointerCancel);

    this.pointerDownState = null;
    this.targets = [];
    this.onHitCallback = undefined;
    this.camera = null;
  }
}
