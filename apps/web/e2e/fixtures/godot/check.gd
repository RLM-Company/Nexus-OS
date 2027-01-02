extends SceneTree
var game
var ticks := 0
var step := 0
var target := [Vector2(-7.9,1.8), Vector2(-3.5,1.8), Vector2(-3.5,0.12), Vector2(8,0.12), Vector2(8,-8)]
func _initialize():
    game = load("res://world.tscn").instantiate()
    root.add_child.call_deferred(game)
func _physics_process(delta):
    ticks += 1
    if ticks <= 2:
        return false
    var pos := Vector2(game.drone.position.x, game.drone.position.z)
    if ticks>2000:
        print("FAIL at ",pos)
        quit(2)
        return true
    if "--save-check" in OS.get_cmdline_user_args():
        if ticks < 75:
            game.fly(Vector2.UP,delta)
        else:
            game.save_progress()
            print("SAVE_OK ",pos)
            quit()
            return true
        return false
    if "--load-check" in OS.get_cmdline_user_args():
        print("LOAD ", pos)
        if pos.y<5:
            print("RESTORE_OK")
            quit()
        else:
            quit(2)
        return true
    if ticks==3:
        game.restart()
    if ticks<100:
        game.fly(Vector2.RIGHT,delta)
        return false
    if ticks==100:
        if pos.x< -6.5 or pos.x> -6.42:
            print("Failed obstacle ",pos)
            quit(2)
            return true
        print("COLLISION_OK ",pos)
        game.restart()
        return false
    if game.finished:
        print("ROUTE_OK ",pos," ticks=",ticks)
        game.restart()
        if game.finished or game.timer!=0:
            quit(2)
        else:
            print("RESET_OK")
            quit()
        return true
    if pos.distance_to(target[step])<0.08:
        step+=1
    if step<target.size():
        game.fly(pos.direction_to(target[step]), delta)
    return false
