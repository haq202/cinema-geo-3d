import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { DRACOLoader } from "three/examples/jsm/loaders/DRACOLoader.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { KTX2Loader } from "three/examples/jsm/loaders/KTX2Loader.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssetLoader } from "@/engine/AssetLoader";
import {
  DEFAULT_SPAWN_HEIGHT_M,
  formatInteractLabel,
  parseSceneNodes,
} from "@/engine/SceneNodeParser";

describe("SceneNodeParser", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("extracts SPAWN_POINT world position, quaternion, and yaw across nested parent transforms", () => {
    const root = new THREE.Group();
    const campusPivot = new THREE.Group();
    campusPivot.position.set(10, 0, -4);
    campusPivot.rotation.y = Math.PI / 4;

    const spawnNode = new THREE.Object3D();
    spawnNode.name = "SPAWN_POINT";
    spawnNode.position.set(0, 1.7, 4);
    spawnNode.rotation.y = Math.PI / 4;

    campusPivot.add(spawnNode);
    root.add(campusPivot);

    // Deliberately leave matrices stale before parsing to verify updateMatrixWorld(true) is called
    const parsed = parseSceneNodes(root);

    expect(parsed.spawnPoint.found).toBe(true);
    expect(parsed.spawnPoint.nodeName).toBe("SPAWN_POINT");
    expect(parsed.spawnPoint.object).toBe(spawnNode);

    // Local (0, 1.7, 4) rotated +45deg around Y => (4*sin(45), 1.7, 4*cos(45)) + (10, 0, -4)
    const offset = 4 * Math.SQRT1_2;
    expect(parsed.spawnPoint.position.x).toBeCloseTo(10 + offset, 5);
    expect(parsed.spawnPoint.position.y).toBeCloseTo(1.7, 5);
    expect(parsed.spawnPoint.position.z).toBeCloseTo(-4 + offset, 5);

    expect(parsed.spawnPoint.quaternion.length()).toBeCloseTo(1, 6);
    expect(parsed.spawnPoint.yaw).toBeCloseTo(Math.PI / 2, 5);
  });

  it("returns a deterministic safe fallback when SPAWN_POINT is missing", () => {
    const root = new THREE.Group();
    const floor = new THREE.Mesh(new THREE.BoxGeometry(10, 1, 10), new THREE.MeshBasicMaterial());
    floor.name = "FloorMesh";
    root.add(floor);

    const parsed = parseSceneNodes(root);

    expect(parsed.spawnPoint.found).toBe(false);
    expect(parsed.spawnPoint.nodeName).toBeNull();
    expect(parsed.spawnPoint.object).toBeNull();
    expect(parsed.spawnPoint.position.toArray()).toEqual([0, DEFAULT_SPAWN_HEIGHT_M, 0]);
    expect(parsed.spawnPoint.quaternion.toArray()).toEqual([0, 0, 0, 1]);
    expect(parsed.spawnPoint.yaw).toBe(0);
  });

  it("hides COLLIDER_* nodes/meshes and merges explicit colliders with visible solid meshes while excluding NOCOL_*, INTERACT_*, SPAWN_POINT, avatar, and hidden nodes", () => {
    const root = new THREE.Group();
    const updateWorldSpy = vi.spyOn(root, "updateWorldMatrix");

    const visualBuilding = new THREE.Mesh(
      new THREE.BoxGeometry(4, 4, 4),
      new THREE.MeshBasicMaterial(),
    );
    visualBuilding.name = "F_Ville_3_Concrete";
    root.add(visualBuilding);

    const instancedTrees = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 3, 1),
      new THREE.MeshBasicMaterial(),
      2,
    );
    instancedTrees.name = "CampusTrees";
    root.add(instancedTrees);

    const colliderGround = new THREE.Mesh(
      new THREE.BoxGeometry(20, 0.5, 20),
      new THREE.MeshBasicMaterial(),
    );
    colliderGround.name = "COLLIDER_Ground";
    root.add(colliderGround);

    const colliderWallsGroup = new THREE.Group();
    colliderWallsGroup.name = "COLLIDER_Walls";
    const wallPartA = new THREE.Mesh(
      new THREE.BoxGeometry(2, 4, 1),
      new THREE.MeshBasicMaterial(),
    );
    wallPartA.name = "WallPartA";
    const wallPartB = new THREE.Mesh(
      new THREE.BoxGeometry(2, 4, 1),
      new THREE.MeshBasicMaterial(),
    );
    wallPartB.name = "WallPartB";
    colliderWallsGroup.add(wallPartA, wallPartB);
    root.add(colliderWallsGroup);

    // Excluded non-solid / special nodes & subtrees
    const nocolDoorway = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2.4, 0.5),
      new THREE.MeshBasicMaterial(),
    );
    nocolDoorway.name = "NOCOL_DoorwayVoid";

    const nocolLowerGroup = new THREE.Group();
    nocolLowerGroup.name = "nocol_decorative_markers";
    const nocolChild = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    nocolChild.name = "RibbonMarker";
    nocolLowerGroup.add(nocolChild);

    const interactGroup = new THREE.Group();
    interactGroup.name = "INTERACT_kiosk";
    const interactChild = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    interactChild.name = "KioskMesh";
    interactGroup.add(interactChild);

    const spawnGroup = new THREE.Group();
    spawnGroup.name = "SPAWN_POINT";
    const spawnMarker = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 0.5, 0.5),
      new THREE.MeshBasicMaterial(),
    );
    spawnMarker.name = "SpawnGizmo";
    spawnGroup.add(spawnMarker);

    const playerAvatarGroup = new THREE.Group();
    playerAvatarGroup.name = "PlayerAvatar";
    const playerAvatarMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 1.35, 0.5),
      new THREE.MeshBasicMaterial(),
    );
    playerAvatarGroup.add(playerAvatarMesh);

    const proceduralAvatarGroup = new THREE.Group();
    proceduralAvatarGroup.name = "ProceduralAvatar";
    const proceduralAvatarMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 1.75, 0.5),
      new THREE.MeshBasicMaterial(),
    );
    proceduralAvatarGroup.add(proceduralAvatarMesh);

    const hiddenHelper = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    hiddenHelper.name = "HiddenHelper";
    hiddenHelper.visible = false;

    const hiddenParent = new THREE.Group();
    hiddenParent.visible = false;
    const childUnderHiddenParent = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    hiddenParent.add(childUnderHiddenParent);

    root.add(
      nocolDoorway,
      nocolLowerGroup,
      interactGroup,
      spawnGroup,
      playerAvatarGroup,
      proceduralAvatarGroup,
      hiddenHelper,
      hiddenParent,
    );

    const parsed = parseSceneNodes(root);

    expect(updateWorldSpy).toHaveBeenCalledWith(true, true);
    expect(parsed.hasExplicitColliders).toBe(true);
    expect(parsed.colliderMeshes).toEqual([
      visualBuilding,
      instancedTrees,
      colliderGround,
      wallPartA,
      wallPartB,
    ]);
    expect(parsed.colliderMeshes).not.toContain(nocolDoorway);
    expect(parsed.colliderMeshes).not.toContain(nocolChild);
    expect(parsed.colliderMeshes).not.toContain(interactChild);
    expect(parsed.colliderMeshes).not.toContain(spawnMarker);
    expect(parsed.colliderMeshes).not.toContain(playerAvatarMesh);
    expect(parsed.colliderMeshes).not.toContain(proceduralAvatarMesh);
    expect(parsed.colliderMeshes).not.toContain(hiddenHelper);
    expect(parsed.colliderMeshes).not.toContain(childUnderHiddenParent);

    expect(colliderGround.visible).toBe(false);
    expect(colliderWallsGroup.visible).toBe(false);
    expect(wallPartA.visible).toBe(false);
    expect(wallPartB.visible).toBe(false);
    expect(visualBuilding.visible).toBe(true);
    expect(instancedTrees.visible).toBe(true);
  });

  it("falls back to visible renderable meshes when COLLIDER_* nodes are absent", () => {
    const root = new THREE.Group();

    const visibleMeshA = new THREE.Mesh(
      new THREE.BoxGeometry(10, 0.2, 10),
      new THREE.MeshBasicMaterial(),
    );
    visibleMeshA.name = "GroundMesh";

    const hiddenMesh = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    hiddenMesh.name = "HiddenHelper";
    hiddenMesh.visible = false;

    const hiddenParent = new THREE.Group();
    hiddenParent.visible = false;
    const childUnderHiddenParent = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    );
    hiddenParent.add(childUnderHiddenParent);

    const visibleMeshB = new THREE.Mesh(
      new THREE.BoxGeometry(2, 3, 2),
      new THREE.MeshBasicMaterial(),
    );
    visibleMeshB.name = "LobbyMesh";

    root.add(visibleMeshA, hiddenMesh, hiddenParent, visibleMeshB);

    const parsed = parseSceneNodes(root);

    expect(parsed.hasExplicitColliders).toBe(false);
    expect(parsed.colliderMeshes).toEqual([visibleMeshA, visibleMeshB]);
  });

  it("extracts ordered INTERACT_* points with world coordinates, labels, and object refs", () => {
    const root = new THREE.Group();
    const wing = new THREE.Group();
    wing.position.set(10, 1, 0);

    const lobbyGroup = new THREE.Group();
    lobbyGroup.name = "INTERACT_main_lobby";
    lobbyGroup.position.set(10, 0.6, 0);
    // Multi-primitive child mesh should not produce a duplicate interaction point
    const lobbyPrimitiveMesh = new THREE.Mesh(
      new THREE.BoxGeometry(0.5, 1.5, 0.5),
      new THREE.MeshBasicMaterial(),
    );
    lobbyPrimitiveMesh.name = "INTERACT_main_lobby_0";
    lobbyGroup.add(lobbyPrimitiveMesh);
    wing.add(lobbyGroup);

    const courtyardNode = new THREE.Object3D();
    courtyardNode.name = "INTERACT_courtyard_north";
    courtyardNode.position.set(0, 1.6, -53);

    const bridgeNode = new THREE.Object3D();
    bridgeNode.name = "INTERACT_infinity_bridge";
    bridgeNode.position.set(0, 7.1, 0);

    root.add(wing, courtyardNode, bridgeNode);

    const parsed = parseSceneNodes(root);

    expect(parsed.interactPoints).toHaveLength(3);
    expect(parsed.interactPoints[0]).toMatchObject({
      id: "INTERACT_main_lobby",
      nodeName: "INTERACT_main_lobby",
      label: "Main Lobby",
      position: [20, 1.6, 0],
      object: lobbyGroup,
    });
    expect(parsed.interactPoints[0]?.worldPosition.toArray()).toEqual([20, 1.6, 0]);

    expect(parsed.interactPoints[1]).toMatchObject({
      id: "INTERACT_courtyard_north",
      nodeName: "INTERACT_courtyard_north",
      label: "Courtyard North",
      position: [0, 1.6, -53],
      object: courtyardNode,
    });

    expect(parsed.interactPoints[2]).toMatchObject({
      id: "INTERACT_infinity_bridge",
      nodeName: "INTERACT_infinity_bridge",
      label: "Infinity Bridge",
      position: [0, 7.1, 0],
      object: bridgeNode,
    });

    expect(formatInteractLabel("INTERACT_mainLobby")).toBe("Main Lobby");
    expect(formatInteractLabel("INTERACT_VIP-lounge")).toBe("VIP Lounge");
    expect(formatInteractLabel("INTERACT_")).toBe("Interaction Point");
  });

  it("wires DRACOLoader and KTX2Loader with detectSupport and nulls + disposes both on cleanup", () => {
    const gltfLoader = new GLTFLoader();
    const dracoLoader = new DRACOLoader();
    const ktx2Loader = new KTX2Loader();

    const setDracoSpy = vi.spyOn(gltfLoader, "setDRACOLoader");
    const setKtx2Spy = vi.spyOn(gltfLoader, "setKTX2Loader");
    const dracoPathSpy = vi.spyOn(dracoLoader, "setDecoderPath");
    const ktx2PathSpy = vi.spyOn(ktx2Loader, "setTranscoderPath");
    const ktx2DetectSpy = vi.spyOn(ktx2Loader, "detectSupport");
    const dracoDisposeSpy = vi.spyOn(dracoLoader, "dispose");
    const ktx2DisposeSpy = vi.spyOn(ktx2Loader, "dispose");

    const mockRenderer = {
      extensions: {
        has: vi.fn(() => false),
        get: vi.fn(),
      },
    } as unknown as THREE.WebGLRenderer;

    const loader = new AssetLoader({
      gltfLoader,
      dracoLoader,
      ktx2Loader,
      renderer: mockRenderer,
      dracoDecoderPath: "/assets/draco",
      ktx2TranscoderPath: "/assets/basis/",
    });

    expect(loader.dracoDecoderPath).toBe("/assets/draco/");
    expect(loader.ktx2TranscoderPath).toBe("/assets/basis/");
    expect(dracoPathSpy).toHaveBeenCalledWith("/assets/draco/");
    expect(ktx2PathSpy).toHaveBeenCalledWith("/assets/basis/");
    expect(ktx2DetectSpy).toHaveBeenCalledWith(mockRenderer);
    expect(setDracoSpy).toHaveBeenCalledWith(dracoLoader);
    expect(setKtx2Spy).toHaveBeenCalledWith(ktx2Loader);

    loader.dispose();

    expect(setDracoSpy).toHaveBeenLastCalledWith(null);
    expect(setKtx2Spy).toHaveBeenLastCalledWith(null);
    expect(dracoDisposeSpy).toHaveBeenCalledTimes(1);
    expect(ktx2DisposeSpy).toHaveBeenCalledTimes(1);
  });

  it("contains zero React, Next.js, Zustand, or DOM references in SceneNodeParser.ts", () => {
    const parserSource = fs.readFileSync(
      path.resolve(__dirname, "../SceneNodeParser.ts"),
      "utf8",
    );
    expect(parserSource).not.toMatch(
      /\bfrom\s+["'](?:react|react-dom|next(?:\/[^"']*)?|zustand(?:\/[^"']*)?)["']/,
    );
    expect(parserSource).not.toMatch(/\b(?:document|window)\b/);
  });
});
