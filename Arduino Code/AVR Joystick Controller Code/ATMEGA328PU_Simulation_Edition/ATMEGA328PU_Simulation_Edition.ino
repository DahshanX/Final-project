

//Pin Setup

const uint8_t Joystick1_X = A1; //Joystick 1 X Axis pinout to ATMGEGA328
const uint8_t Joystick1_Y = A2; //Joystick 1 Y Axis pinout to ATMGEGA328
const uint8_t Joystick1_Switch = A0; //Joystick 1 Switch pinout to ATMGEGA328

const uint8_t Joystick2_X = A4; //Joystick 2 X Axis pinout to ATMGEGA328
const uint8_t Joystick2_Y = A5; //Joystick 2 Y Axis pinout to ATMGEGA328
const uint8_t Joystick2_Switch = A3; //Joystick 2 Switch pinout to ATMGEGA328

const uint8_t Mode_Switch =  3; //Mode Switch pinout to ATMEGA328
const uint8_t Release_Switch = 4; //Gripper release Switch pinout to ATMEGA328


//Settings

const int Center = 512; //Joystick center point at 512
const int Deadzone = 40; //Allow some drift from stick 
const float Slow_Axis_Speed = 0.5f; //Speed at Slow Mode
const float Normal_Axis_Speed = 1.0f; //Speed at normal Mode
const uint16_t LOOP_MS = 20; //Check every 20 ms

//Joint Settings and Definations

enum  {Base,Shoulder,ELBOW,WRIST_PITCH,WRIST_ROLL,Gripper,Joints};
const float MIN_DEG [Joints] = {0,0,0,0,0,0}; //Min Degree for joints TO BE CALIBRATED
const float MAX_DEG [Joints] = {180,180,180,180,180,180}; //Max Degree for joints TO BE CALIBRATED
const float PARK_DEG [Joints] = {90,90,90,90,90,90}; //Park Degree position TO BE CALIBRATED
const float GRIPPER_RELEASE_DEG = 0; //Release gripper angle TO BE CALIBBRATED

//Packet Info

struct Packet {
    uint8_t Pack_NUM; //Current packet number
    uint8_t Angles [Joints]; //Each joints current angle
    uint8_t Flags; //0x01 Mode 0x02 Speed 0x04 Parking 0x08 Gripper Release
};

//Packet Transmit Function

void Transmit(const Packet& p) {
    static uint8_t n = 0; //Number to check packet
    if(++n < 5) return; //Let console print every 5th packet
    n = 0;
    Serial.print("Packet Number = ");
    Serial.print(p.Pack_NUM);
    Serial.print("Mode = ");
    Serial.print((p.Flags & 0x01) ? 1 : 0);
    Serial.print("Speed = ");
    Serial.print((p.Flags & 0x02) ? "Slow" : "Normal");
    Serial.print("Parking = ");
    Serial.print((p.Flags & 0x04) ? 1 : 0);
    Serial.print("Release = ");
    Serial.print((p.Flags & 0x08) ? 1 : 0);
    Serial.print("Base Angle =");
    Serial.print(p.Angles[Base]);
    Serial.print("Shoulder Angle =");
    Serial.print(p.Angles[Shoulder]);
    Serial.print("Elbow Angle =");
    Serial.print(p.Angles[ELBOW]);
    Serial.print("Wrist P Angle =");
    Serial.print(p.Angles[WRIST_PITCH]);
    Serial.print("Wrist R Angle =");
    Serial.print(p.Angles[WRIST_ROLL]);
    Serial.print("Gripper Angle =");
    Serial.print(p.Angles[Gripper]);
    Serial.println();
}

//Flag and Reading Initialization

float Angles[Joints];
bool SlowMode=false, Parking = false;


//Read Joystick position

float ReadPosition(uint8_t pin) {
    int position = analogRead(pin) - Center; //Read the joystick location minus it being centered
    if (position >= - Deadzone && position <= Deadzone) return 0; //Check if within Deadzone range if so then no movement
    position += (position > 0) ? -Deadzone : Deadzone; //Remove Deadzone from reading
    float normalized = (float)position / (Center - Deadzone); //Normalize Reading
    if (normalized > 1) normalized = 1; //Clamp to 1 if over 1
    if (normalized < -1) normalized = -1; //Clamp to -1 if under -1
    return normalized;
}

//Move Joint

void Move(uint8_t Joint, float Movement_Angle){
    Angles[Joint] += Movement_Angle * (SlowMode ? Slow_Axis_Speed : Normal_Axis_Speed ); //Move Arm by speed factor
    if (Angles[Joint] < MIN_DEG[Joint]) Angles[Joint] = MIN_DEG[Joint]; //If angle degree less than min clamp to min
    if (Angles[Joint] > MAX_DEG[Joint]) Angles[Joint] = MAX_DEG[Joint]; //If angle degree more than max clamp to max
}

//Move joints to parked position

void Park() {
    Parking = false;
    for (uint8_t i = 0; i < Joints; i++){
        if (Angles[i] < PARK_DEG[i] - Normal_Axis_Speed) { Angles[i] += Normal_Axis_Speed; Parking =true;} //Park the arm continously by factors of parking step if not close to park postion
        else if (Angles[i] > PARK_DEG[i] + Normal_Axis_Speed) { Angles[i] -= Normal_Axis_Speed; Parking =true;} //Park the arm continously by factors of parking step if not close to park postion
        else Angles[i] = PARK_DEG[i]; //If close to park position then set to it
    }
}

//Initial setup

void setup(){
    Serial.begin(19200);
    pinMode(Joystick1_Switch,INPUT_PULLUP); //Set switches to instant pullup
    pinMode(Joystick2_Switch,INPUT_PULLUP);
    pinMode(Mode_Switch,INPUT_PULLUP);
    pinMode(Release_Switch,INPUT_PULLUP);
    for (uint8_t i = 0; i < Joints; i++) Angles[i] = PARK_DEG[i];
}

//Looped commands

void loop() {
    static uint8_t Pack_NUM = 0;
    static uint32_t Last = 0;

    if (millis() - Last < LOOP_MS) return;
    Last = millis();

    bool Joystick1_down = (digitalRead(Joystick1_Switch) == LOW);
    bool Joystick2_down = (digitalRead(Joystick2_Switch) == LOW);

    if (Joystick1_down) Parking = true;
    if (Joystick2_down) SlowMode = !SlowMode;

    bool Mode_Enabled = (digitalRead(Mode_Switch) == LOW);
    bool Release = (digitalRead(Release_Switch) == LOW);

    if (Parking){
        Park();
    }
    else if (Mode_Enabled){
        Move(Base,ReadPosition(Joystick1_X));
        Move(Shoulder,ReadPosition(Joystick1_Y));
        Move(ELBOW,ReadPosition(Joystick2_X));
        Move(WRIST_PITCH,ReadPosition(Joystick2_Y));
    }
    else{
        Move(WRIST_ROLL,ReadPosition(Joystick1_X));
        Move(Gripper    ,ReadPosition(Joystick1_Y));
        Move(ELBOW,ReadPosition(Joystick2_X));
        Move(WRIST_PITCH,ReadPosition(Joystick2_Y));
    }
    if (Release && !Parking)  Angles[Gripper] = GRIPPER_RELEASE_DEG;

    Packet p;
    p.Pack_NUM = Pack_NUM++;
    for (uint8_t i = 0; i < Joints; i++) p.Angles[i] = (uint8_t)(Angles[i] + 0.5f);
    p.Flags=0;
    if (Mode_Enabled)             p.Flags |= 0x01;
    if (SlowMode)                 p.Flags |= 0x02;
    if (Parking)                  p.Flags |= 0x04;
    if (Release)                  p.Flags |= 0x08;
    
    Transmit(p);


}